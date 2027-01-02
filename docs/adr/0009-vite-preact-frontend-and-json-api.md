# ADR-0009: Vite 8, Preact 11 frontend, JSON APIs, and strict CSP

- Status: Accepted
- Date: 2026-12-29
- Audited baseline: `main` @ `2f41aaee4f8e243c41935b5ea6e5463cd16d7d23` (`package.json` `1.1.0`, `CURRENT_SCHEMA_VERSION = 6`)
- Supersedes (partially): [ADR-0003](0003-node-http-eta-ssr-and-sse.md) — **supersedes Eta SSR and zero-build progressive enhancement; explicitly retains `node:http` and Server-Sent Events (SSE)**
- Implementation roadmap: [docs/v3-preact-roadmap.md](../v3-preact-roadmap.md)

> **Lifecycle rule:** `docs/adr/0003-node-http-eta-ssr-and-sse.md` MUST NOT be marked `Superseded` while this ADR is `Proposed`. Both status updates (`ADR-0009 → Accepted`, `ADR-0003 → Partially superseded by ADR-0009`) commit together in **PR 0** on `refactor/preact-admin`.

## Context

[ADR-0003](0003-node-http-eta-ssr-and-sse.md) chose `node:http`, Eta server-rendered HTML, zero-build progressive enhancement, and Server-Sent Events (SSE) so v2 could establish strict privacy boundaries, authoritative first renders, and minimal browser tooling while rebuilding the backend domain.

As Tapboard evolves toward `v3.0.0`—a wall-tablet-first taproom console with multi-step Tap/Swap wizards, hands-free live scale taring, unified Open Connectors ([ADR-0010](0010-open-connectors.md)) with a live payload inspector, client-side Pour-Replay diagnostics over `detector.ts`, a multi-viewport Display Studio, SVG Insights dashboards, and guided BJCP/Tasting Party workflows—Eta + `POST → 302` creates compounding friction:

- Full-page reloads tear down SSE connections, interrupt audio/weighing feedback, and break multi-step wizard and undo flows.
- Sharing visual components (`TapCard`, `VesselSvg`, `TapWarsBanner`, `FlavorProfile`) across Public displays and Admin previews without drift requires either brittle vanilla DOM reconciliation (`public/js/dashboard.js`) or duplicate templates.
- Maintaining two rendering stacks (Eta SSR + Preact) splits navigation state, auth/CSRF recovery, CSS auditing, and E2E harnesses.

Meanwhile, the `node:http` server (`src/infrastructure/http/`), SSE hub (`src/infrastructure/sse/hub.ts`), SQLite modular monolith (`src/features/*`), and 4-layer CSS token/theme architecture (`public/css/tokens.css`, `public/css/components.css`, `src/features/display/palette.ts`) remain sound and are preserved.

## Alternatives Considered

1. **Keep Eta SSR everywhere + expand vanilla JS (`public/js/`):** Avoids a frontend bundler, but multi-step wizards, live payload mapping, client-side Pour-Replay over `detector.ts`, and inline `401` PIN re-unlock without losing form state would force writing an ad-hoc reactive framework inside vanilla JS with no type safety.
2. **Preact SPA for Admin only; keep Eta SSR for Public (`/` and `/taps/:tapId/story`):** Limits churn on public screens, and most operational pain is in Admin. However, `views/public/` is only 4 small templates (~180 lines) backed by 51 shared partials; keeping Eta solely for Public forces duplicating `TapCard`, `VesselSvg`, `TapWarsBanner`, and `FlavorProfile` across Eta and Preact (or keeping `public/js/dashboard.js` reconciliation alive), retains the `eta` runtime dependency forever, and prevents Display Studio inline previews from rendering the exact Public components.
3. **Hybrid Preact islands mounted inside Eta Admin pages:** Avoids a full Admin router, but creates double navigation state (`POST → 302` on untouched pages vs. JSON `fetch` in islands), duplicated layout/session/CSRF handling, SSE teardown on page transitions, and indefinite dual-stack maintenance.
4. **Unified Vite 8 + Preact 11 frontend across Public and Admin (Chosen):** Two lean Vite entry points (`client/public`, `client/admin`) sharing one component library (`client/shared/components/`) and one pure domain math directory (`src/shared/`), removing `eta`, `views/`, and legacy `public/js/` cleanly in PR 5 while keeping `node:http`, SSE, SQLite, and strict CSP intact.

## Decision

Tapboard **retains `node:http`** (no Express/Fastify) and **retains Server-Sent Events (SSE)** from [ADR-0003](0003-node-http-eta-ssr-and-sse.md), while replacing Eta SSR and zero-build progressive enhancement with **Vite 8 (Rolldown) + Preact 11 + `@preact/signals` + `preact-iso`** over dedicated JSON APIs.

### 1. Pinned Frontend Stack (Pure Preact, Zero `preact/compat`)

All dependencies use **exact pinned versions** in `package.json` (matching repo convention; no `^` or `>=` ranges):

- Target pins (verify peer compatibility via `npm ls` in PR 0):
  - `vite`: `"8.4.6"`
  - `preact`: `"11.1.1"`
  - `@preact/signals`: `"2.12.0"` (requires `>= 2.11.4` for Preact 11.1+ VNode compatibility)
  - `preact-iso`: `"2.12.2"`
  - `@preact/preset-vite`: `"2.10.6"`
- **Documented fallback:** If any peer-dependency incompatibility surfaces in PR 0 against Preact 11, pin `preact: "10.29.8"` + `@preact/signals: "2.10.0"` with zero architectural changes.
- **No `preact/compat` and no drag-and-drop library:** Tapboard has at most 6 taps and targets wall-mounted touchscreens. Tap ordering uses explicit Move Up/Down (`↑`/`↓`) buttons and pipeline transitions use a `"Move to…"` picker. Dialogs and menus prefer native HTML `<dialog>` and the Popover API (evaluate `@floating-ui/dom` only if native positioning proves insufficient).

### 2. Dual Vite Entries, Tested HTML Shell Renderer, and Bootstrap Protocol

- Vite 8 builds two browser entries under URL prefix **`/assets/app/`** (separate from existing `/assets/css/*` to prevent path collisions):
  - **`client/public`**: Public Tapboard (`/`), Brew Story (`/taps/:tapId/story`), Tasting & BJCP Party (`/party/:code`), and Admin Login (`/admin/login`).
  - **`client/admin`**: Scoped Admin SPA mounted with `<LocationProvider scope="/admin">` so links leaving Admin (`/`, `/taps/:id/story`, backup downloads) trigger full browser navigation.
- **NFC Tag Route Semantics (Preserved Exactly):**
  - `/t/:number` (**unauthenticated guest**): server-side `302` redirect to `/taps/:tapId/story?tag=1` (or `/` if retired/unassigned, without leaking why).
  - `/t/:number` (**signed-in Admin**): serves the Admin SPA phone-tag quick-action view (Swap/Put-on-keg, Line Cleaned, Taste, Finish Scale Check, All settings).
  - `/k/:number` (**everyone**): keg inventory is never public; unauthenticated requests redirect (`302`) to `/admin/login?next=/k/:number`; signed-in Admins receive the Admin SPA keg-tag quick-action view.
- **One Small, Tested HTML Shell Renderer (`src/features/web/shell.ts`):**
  - Node serves HTML shells via one pure, unit-tested renderer (`Cache-Control: no-store`).
  - Resolves hashed JS/CSS tags from Vite's `manifest.json` (or Vite HMR entries only when `NODE_ENV=development` and `TAPBOARD_VITE_DEV=1`).
  - For public routes (`/`, `/taps/:tapId/story`, `/party/:code`), embeds initial projected JSON strictly inside `<script type="application/json" id="tapboard-bootstrap">` (never `<link rel="preload">` as an alternative). The serializer escapes `<`, `>`, `&`, `\u2028`, and `\u2029` to Unicode escapes and is verified by dedicated XSS/escape unit tests.
  - **Bootstrap Revision & Race Elimination:** Node captures `livePosition = liveUpdates.position()` _before_ reading domain state and embeds `{ buildId, livePosition, data }` in the bootstrap JSON. On initial mount, `EventSource` connects immediately with `?since=<livePosition>` so any change occurring between HTML render and first SSE open is replayed (or triggers a single resync if evicted from the ring buffer).
  - **Performance target:** Zero sequential data-fetch waterfall before initial render; measured First Contentful Paint (FCP) ≤ 500 ms on local-LAN Raspberry Pi / wall-tablet Chromium.

### 3. Stale Client Recovery After Deploys

Long-lived TV and wall-tablet browsers stay open for weeks across releases:

- HTML shell responses always send `Cache-Control: no-store`.
- Server computes a deterministic `buildId` from the SHA-256 of Vite's `manifest.json` at startup, embeds it in bootstrap JSON, and emits it on SSE connect (`hello` event).
- On `buildId` mismatch, clients schedule a clean `window.location.reload()` when idle (no active wizard/form edit or active weighing lock; TVs reload immediately).
- **Admin holds (PR 4.2 follow-up):** an edited form and a paused Scale Check each hold the reload through `AdminClient.holdReload()`. While one is held, Admin closes its live stream, says that Tapboard was updated and offers **Reload now**. The reload runs when the last hold ends or the operator opens another page. Every later section uses the same hold.
- Clients listen for `vite:preloadError` / chunk script load failures and execute a loop-guarded single hard reload (throttled via `sessionStorage` timestamp so an offline server cannot cause a reload loop).

### 4. Preserved 4-Layer CSS System, `@layer` Ordering, and Complete Production CSP

- Tapboard retains its 4-layer CSS system (`tokens`, `base`, `components`, `features`): `public/css/tokens.css`, `public/css/components.css`, and dynamic `/assets/css/display.css` (`src/features/display/palette.ts`) remain the single theme/token source of truth.
- **Deterministic cascade order:** `public/css/tokens.css` (always the first stylesheet loaded on every page) MUST begin with `@layer tokens, base, components, features;` before any rules so Vite-bundled CSS chunks cannot invert layer precedence.
- `scripts/check-css.ts` extends to scan `client/**/*.tsx` (zero raw color literals, zero `!important`, valid layers, no dead selectors) and enforces (via `check-css.ts` or `oxlint`) a **ban on string `style="..."` props in TSX** (CSSOM object `style={{ ... }}` only).
- **Complete Production CSP (`src/infrastructure/http/security/headers.ts`):**
  - Default (all routes):
    ```text
    default-src 'self'; base-uri 'self'; frame-ancestors 'none'; object-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-src 'none'; form-action 'self'
    ```
  - Display Studio parent (`/admin/display*`): relaxes only `frame-src 'self'` (same-origin iframe).
  - Display Studio preview (`/admin/display/preview`): relaxes only `frame-ancestors 'self'` and sets `X-Frame-Options: SAMEORIGIN`.
  - Development only (`NODE_ENV=development` + `TAPBOARD_VITE_DEV=1`): adds `ws://127.0.0.1:5173` to `connect-src` for Vite HMR. Vite scripts load from the same origin.
- **CSP-Safe Display Studio Previews (Zero Preview SSE):**
  - Multi-viewport previews (`/admin/display/preview`) open **zero** SSE connections (preserving the browser's ~6 HTTP/1.1 connection limit per origin on plain-HTTP LAN).
  - The parent Display Studio pushes live state and draft theme overrides via `postMessage`. Both parent and iframe validate `event.origin === window.location.origin` and exact `event.source` identity before accepting messages.
  - Inside the preview iframe, draft theme/palette overrides apply exclusively via CSSOM (`document.documentElement.style.setProperty(...)`) and `<link>` updates—never `<style>` tag injection.
  - **As built (PR 4.5):** one frame shows one screen at a time: phone (390×844), tablet (1280×800) or TV (1920×1080), scaled to fit. The parent sends the guest projection and the choices that aren't saved, and the frame reads nothing from the server. `/admin/display/preview` checks the session without extending it. The palettes come from the generated stylesheet, so a draft only changes the `<link>`.
  - **The document's CSP (PR 4.5):** the console changes pages without a load, so a document keeps the CSP of the page it was loaded at. Links from other pages therefore load Display Studio as a new document, and Display Studio reloads itself once if Back opened it in another one. The CSP stays as it is.
- All Insights and Diagnostics charts render as pure Preact `<svg>` components inheriting CSS tokens under strict CSP.

### 5. Dedicated JSON APIs, Unified Error Contract, Security, and SSE Discipline

- **Strict Public vs. Admin Privacy Boundary:**
  - `/api/public/*` and public HTML bootstrap payloads NEVER vary by Admin session cookie and NEVER include household `timeZone`, pour history, secrets, raw provider payloads, Mystery-hidden fields, or unpublished BJCP aggregates.
  - `history` is **stripped completely** from `GET /api/public/taps/:tapId/story` (owner decision); pour history (in household `timeZone`) and Admin tap-story details are served exclusively under `/api/admin/taps/:id/*`.
  - Automated privacy tests assert zero leakage of Mystery-hidden and unpublished-BJCP fixtures across serialized HTML bootstrap, `/api/public/*`, `/api/public/events` SSE, and outbound connector deliveries.
- **Canonical JSON Error Contract (All `/api/admin/*` and `/api/public/*` Routes):**
  Every error response uses one shape:
  ```json
  {
    "error": {
      "code": "domain.specific_code",
      "message": "Plain-English actionable message.",
      "fields": { "fieldName": "Field-level validation error." },
      "current": {},
      "revision": 12,
      "retryAfterSeconds": 30
    }
  }
  ```
  Status codes: `400` (malformed JSON/parameters), `401` (unauthenticated / expired session), `403` (CSRF or Origin mismatch), `404` (resource not found), `409` (optimistic concurrency conflict with `{ current, revision }`, or `workspace.mismatch`, or domain state conflict), `413` (payload too large), `422` (validation failure with `{ fields }`), `429` (rate limited with `retryAfterSeconds`), `500` (unexpected internal error; never leaks stack traces or secrets).
- **Session Expiry, CSRF Refresh, and Opaque Lock Overlay:**
  - Admin SPA hydrates `{ authenticated, csrfToken, workspace, buildId }` from `GET /api/admin/session`.
  - All `/api/admin/*` mutations enforce session cookie + `Origin` + `X-CSRF-Token`.
  - Server tracks open Admin SSE streams by session ID and **actively closes** them on session expiry, logout, or PIN change.
  - Because `EventSource` does not expose HTTP `401`, on any SSE `onerror` the Admin client probes `GET /api/admin/session` before backing off.
  - `apiClient` coalesces concurrent `401` responses into **one** inline PIN re-unlock modal. On `403` (`csrf.invalid`), it refreshes `GET /api/admin/session` once and retries cleanly.
  - **Session activity (PR 4.2 follow-up):** saves and opening another Admin page extend the inactivity deadline. The client reports navigation with `POST /api/admin/session`. GET views, live refreshes and the previews that a page asks for by itself never extend it, so an unattended tablet still locks.
  - When locked, the PIN overlay renders as a **fully opaque curtain** covering/unmounting Admin data (`inert` background) so guests standing near the wall tablet cannot read Mystery tap names or Admin settings.
  - **Drafts across a lock (PR 4.2 follow-up):** the lock removes the page, and typed values wait in that tab's memory only. After the PIN they return to the same form as unsaved edits. Opening another page, switching workspace or reloading discards them. Passwords, access tokens, secret header values, API keys and PINs are never kept this way: the lock drops them, and the page says so.
  - **BJCP scoresheets (PR 4.4 exception):** a sheet takes long to fill in, so an unfinished solo or host scoresheet and the remembered judge profile stay in the browser's `localStorage`. They survive a reload, a lock and a closed tab. A sheet is removed when it is saved or discarded, or 30 days after its last change. If two tabs left one each for the same scoresheet, the one typed over the newer revision opens, and saving or discarding it removes both. No other form stores what was typed.
  - **This display (PR 4.5 exception):** one browser's own theme, font, accent, units, serving temperature and layout stay in its `localStorage`, under one key for Live and one for Simulation. They belong to one screen by design, hold nothing private, and are applied before the first paint.
- **Concurrent Edits (PR 4.2 follow-up):**
  - Every save of a setting moves the `updatedAt` revision of the record its form shows (Tap, Beverage, Filled Keg or Keg), whichever feature stores it, and a form sends the revision it was merged with. The server refuses an older one with `409`.
  - A form merges each field three ways: what it last synced, what the server has now, and what the control holds. An untouched field follows the server. An edited field stays. When both changed the same field, the form pauses autosave, shows the other value and lets the operator save or keep the other change.
  - A form with a list of rows (mapping fields, extra headers) keeps each row in its place when another device adds, removes or moves one, so an edit never lands on another field or header (PR 4.6).
  - When the units change on another device, a number that was typed but not saved goes back to the saved value, and the form says so. Otherwise it would be saved in the wrong unit (PR 4.6).
  - A refused autosave merges the newer view and retries once the fields no longer conflict. PRs 4.4–4.6 reuse `client/admin/form-fields.ts` and the shared form in `client/admin/forms.tsx`.
  - The stale-revision `409` carries `{ current, revision }` with only the fields the form already shows. Existing `/api/admin/*` routes still accept a request without a revision, so that their clients keep working. The form actions require one.
  - **Settings without a stored revision (PR 4.6):** default values, tasting defaults, guest access, retention, a destination's settings and Brewfather's account use the values the form shows as their revision, so no table changes.
  - **Undo and leaving (PR 4.3):** a self-saving form offers Undo for eight seconds, as a normal save against the current revision. A page with an unsaved edit asks before it is left.
- **Idempotency Keys on Non-Idempotent Mutations:**
  - Kick, Swap, Undo, Create Fill/Keg/Beverage/Tap, Manual Pour, Line/Keg Cleaned, and BJCP Publish require an `Idempotency-Key` header (client-generated UUID per user action). Server stores `(workspace, key, request_hash, status, response_json)` in a bounded SQLite table (short TTL, e.g., 10 min) so timed-out retries never double-kick or create duplicate fills.
  - **Keys shown once (PR 4.6):** the table never holds a new key. The reply to the request that made it carries the key, with `cache-control: no-store`, and the stored reply says only that it exists. A retry after a lost reply makes no second key and says to replace the first. The page holds the key in memory, so a reload, a lock or leaving drops it. It is in no address, log or Activity entry.
  - **Requests that carry a secret (PR 4.6):** `request_hash` is an HMAC whose random key lives only in the process, because a plain hash of a short secret can be reversed. After a restart such a retry is refused.
  - **The Admin PIN (PR 4.6):** changing it has a route of its own, which stores neither its request nor its reply. Wrong current PINs count toward the sign-in limit.
- **Live / Simulation Workspace Isolation:**
  - Switching workspace aborts all in-flight `AbortController` fetches, closes and reconnects SSE, and resets the `@preact/signals` store.
  - Every `/api/admin/*` mutation includes `X-Tapboard-Workspace: live | simulation`. Server rejects any mismatch with `409 Conflict` (`workspace.mismatch`).
- **SSE Connection Budget:**
  - At most **1** persistent `/api/admin/events` stream per Admin tab.
  - The dedicated live scale tick stream (`/api/admin/scales/events`) opens **only** while Weighing or Live Scale Diagnostics views are mounted and closes immediately on unmount. It reopens by itself after an error, or after ten seconds without a tick (the server ticks every second), so a server restart never leaves an old weight on screen.
  - Preview iframes open **0** SSE streams.

### 6. Physical `src/shared/` Purity & Three-Way TypeScript 7 Split

- Pure, runtime-agnostic domain modules are **physically moved** into `src/shared/` (no barrel re-exports from `src/features/` that could pull server modules transitively):
  - Telemetry & pour math (`detector.ts`, `detector-config.ts`, `detector-tuning.ts`, `flow-detector.ts`, canonical reading types settled in [ADR-0010](0010-open-connectors.md)), forecasting (`forecast.ts`, `projections.ts`), weighing (`weighing.ts`), pure `flavor-v5` axis/profile types (`TASTING_AXES`, `PublicFlavorProfile`, `drink-numbers.ts`), and pure tasting/BJCP calculators.
  - Node-coupled modules (`src/features/story/flavor/sourced.ts` using `node:fs`, `src/features/display/palette.ts` using `node:crypto`) remain strictly server-only.
- `tsconfig.json` splits into three projects checked by `npm run typecheck` and `oxlint`:
  - `tsconfig.server.json` (`NodeNext`, `types: ["node"]`, `erasableSyntaxOnly: true`)
  - `tsconfig.shared.json` (`ES2024` only — **no `node` types, no `DOM` types**)
  - `tsconfig.client.json` (`Bundler`, `ES2024` + `DOM` + `DOM.Iterable`, `jsx: "react-jsx"`, `jsxImportSource: "preact"`)
- `scripts/check-architecture.sh` enforces **transitively**:
  - `src/shared/**` may import **only** `src/shared/**` (zero `src/features/*`, `src/infrastructure/*`, `node:*`, or DOM).
  - `client/**` may import **only** `client/**` and `src/shared/**`.

### 7. Local Dev Proxy, Distroless Docker, Accessibility, Testing, and Bundle Budgets

- **Local Development (Origin-Safe):**
  - `src/infrastructure/http/security/origin.ts` strictly enforces canonical `Origin` equality.
  - Local HMR runs Node on `:3000` with `NODE_ENV=development TAPBOARD_VITE_DEV=1 TAPBOARD_EXTERNAL_ORIGIN=http://127.0.0.1:5173`, and Vite on `:5173` serving `/@vite/*`, `/client/*`, `/src/shared/*`, `/node_modules/*` while proxying **all other routes** (`/`, `/admin/*`, `/taps/*`, `/party/*`, `/t/*`, `/k/*`, `/api/*`, `/assets/*`, `/healthz`) to `http://127.0.0.1:3000` with `changeOrigin: false`. This preserves `Origin`, cookies, HTML shell bootstrap JSON, and HMR without importing `vite` into `src/`.
  - `Dockerfile.dev` builds the client bundle during image build so single-port `:3000` workflows (`tapboard-dev rebuild`) remain identical.
- **3-Stage Distroless Production `Dockerfile` & Manifest Allowlist:**
  1. `client-builder` (`node:24-trixie-slim`): `npm ci --ignore-scripts` + `npm run build:client` → emits `/assets/app/*` + `manifest.json`.
  2. `server-deps` (`node:24-trixie-slim`): `npm ci --omit=dev --ignore-scripts` (zero Vite/Preact/build tools in runtime `node_modules`; verified against `better-sqlite3@13.2.0` which ships Node-API `prebuilds/linux-x64.node` and `prebuilds/linux-arm64.node` directly in its npm tarball—proven on every PR by CI's `production-container` and `production-container-arm64` jobs).
  3. `runtime` (`gcr.io/distroless/nodejs24-debian13:nonroot`): root-owned read-only `/app`, `USER 1000:1000`, writable `/app/data` only.
  - At startup, Node reads `manifest.json` and registers every emitted chunk into `src/infrastructure/http/static-assets.ts` with `Cache-Control: public, max-age=31536000, immutable`.
- **Testing Split (No New Unit Test Runner):**
  - Keep pure UI state machines, formatters, and reducers in `.ts` modules tested directly under `node:test`.
  - Cover Preact `.tsx` components, routing, accessibility, and strict-CSP `securitypolicyviolation` assertions in Playwright (`npm run test:e2e`, which builds the production Vite bundle first so Playwright always tests compiled production assets).
- **Accessibility Baseline (`v3.0.0` Mandatory):**
  - SPA route transitions update `document.title` and move focus cleanly to `<main>` / page `<h1>` (or announce via polite live region).
  - Full keyboard operability, Escape-to-close dialogs/overlays, `prefers-reduced-motion` compliance, and `≥ 48px` minimum touch targets on wall-tablet controls.
- **CI-Enforced Total JS Bundle Budgets (`scripts/check-bundle-size.ts`):**
  - `client/public` initial load (gzipped total JS): **≤ 45 KB target / 50 KB hard cap**.
  - `client/admin` core initial load (gzipped total JS, excluding lazy-loaded studios): **≤ 85 KB target / 100 KB hard cap**. Display Studio, Connections, Equipment, System, the Activity log and Simulation load by dynamic `import()` when they are opened, and so will the heavy 3.x studios (Pour-Replay Diagnostics, Insights).

## Consequences

- **Unified UI stack & zero-duplication math:** Eliminates Eta, vanilla DOM reconciliation (`public/js/dashboard.js`), and split SSR/client state; Pour-Replay diagnostics and forecasting execute the exact server `src/shared/` modules in the browser.
- **Preserved backend & security invariants:** `node:http`, SSE, SQLite ownership, distroless read-only containers, strict production CSP, static asset allowlisting, and Mystery/BJCP privacy boundaries remain intact.
- **Accepted trade-offs:**
  - **JavaScript is required on every page**—Public Tapboard, Brew Story, Guest Tasting / BJCP Party, Admin Login, NFC Tag views, the BJCP print sheet, and Admin Console—with **no** no-JS fallbacks (explicit owner decision).
  - Adds a Vite 8 build step to CI, `Dockerfile`, and `npm run test:e2e`, plus maintaining the 3-way `tsconfig` boundary and bundle-size guardrail.

---

### Companion Edits Required in PR 0 (on `refactor/preact-admin`)

1. **`docs/adr/0009-vite-preact-frontend-and-json-api.md`** & **`docs/adr/0010-open-connectors.md`** — update `Status:` from `Proposed` to `Accepted`.
2. **`docs/adr/0003-node-http-eta-ssr-and-sse.md`** — update header status line simultaneously:
   ```markdown
   - Status: Partially superseded by [ADR-0009](0009-vite-preact-frontend-and-json-api.md) (`node:http` and SSE retained; Eta SSR and zero-build client JS superseded)
   ```
3. **`CLAUDE.md`**, **`docs/architecture.md`**, **`docs/development.md`**, **`docs/telemetry-clients.md`** — update in PR 0 so coding agents follow the new frontend, testing, and connector contracts immediately.
