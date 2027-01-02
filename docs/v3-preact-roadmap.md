# Tapboard v3.0.0 — Preact Frontend & Open Connectors Implementation Guide

This is the approved execution roadmap and agent handoff guide for `v3.0.0` ([ADR-0009](adr/0009-vite-preact-frontend-and-json-api.md) and [ADR-0010](adr/0010-open-connectors.md)).

- **Audited baseline:** `main` @ `2f41aaee4f8e243c41935b5ea6e5463cd16d7d23` (`package.json` `1.1.0`, `CURRENT_SCHEMA_VERSION = 6`)
- **Target integration branch:** `refactor/preact-admin` (cut from `main` **only after** the Start Gate below is complete)
- **Target release:** `v3.0.0` (followed by `v3.1.0`–`v3.4.0` minor releases from `main`)

---

## 1. Start here (Agent Kickoff Playbook)

If you were asked to start or continue `ADR-0009` / `ADR-0010` / `v3.0.0`:

1. **Read [`CLAUDE.md`](../CLAUDE.md), [`ADR-0009`](adr/0009-vite-preact-frontend-and-json-api.md), and [`ADR-0010`](adr/0010-open-connectors.md) first.** `CLAUDE.md` rules apply to every coding agent until PR 0 updates them on `refactor/preact-admin`.
2. **Verify the Start Gate (Section 3) before cutting `refactor/preact-admin`:**
   - Do **not** start PR 0 if the current BJCP judging / `flavor-vN` release has not yet been tagged and confirmed running in production (unless the operator explicitly confirms the Start Gate is cleared and supplies the production tag/SHA/schema version).
3. **Check the PR tracker table below** and open PRs on GitHub (`gh pr list`) to find the next unfinished PR.
4. **Target `refactor/preact-admin` for PR 0 through PR 5** (`v3.0.0` work reaches `main` only as step 3 of the Cutover Plan in Section 5). Update the `State` column in the tracker table in every PR.
5. **Run the full quality gate before opening every PR:** `npm run check`, `npm run test:e2e`, and (when Docker is available) `bash scripts/check-production-container.sh`. Keep `src/features/simulation/` current in the same PR whenever domain/UI state changes.

### PR Tracker (`v3.0.0` on `refactor/preact-admin`)

| Step       | PR / Milestone                                 | Target Branch           | Deliverable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | State                        |
| :--------- | :--------------------------------------------- | :---------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------- |
| **Gate**   | Production Release Gate                        | `main`                  | BJCP judging & finalized `flavor-vN` released and running in production; prod tag/SHA/schema recorded; prod DB copy captured; 4-default BJCP audit complete                                                                                                                                                                                                                                                                                                                                                                                                                        | Cleared (operator confirmed) |
| **PR 0**   | Build Pipeline, Guardrails, Docs & ADRs        | `refactor/preact-admin` | Accept `ADR-0009` & `ADR-0010`; partially supersede `ADR-0003`; update `CLAUDE.md` & docs; Vite 8 + Preact 11 exact pins; 3-way `tsconfig`; physical move to `src/shared/` + transitive purity; `/assets/app/` manifest allowlist; Origin-safe dev proxy; 3-stage distroless `Dockerfile`; `@layer` order + `check-css.ts` TSX/style rules; bundle-size CI check; Playwright CSP smoke test; `docs/v3-admin-parity-matrix.md`                                                                                                                                                      | Implemented in PR 0          |
| **PR 1**   | Open Connectors Core (Backend)                 | `refactor/preact-admin` | `CanonicalReading` (`src/shared/telemetry/reading.ts`), unbound channel discovery buffer, webhook `PUT`/`PATCH` + path-only URL templates (`{{tap.number}}`), auto SQLite migration, Simulation parity, tests for scenarios `a`–`h` (existing Eta screens keep working)                                                                                                                                                                                                                                                                                                            | Implemented in PR 1          |
| **PR 2**   | Public & Guest Pages (`client/public`)         | `refactor/preact-admin` | Tested HTML shell renderer (`src/features/web/shell.ts`), `buildId` + `livePosition` bootstrap JSON (`no-store`), `?since=<livePosition>` SSE resync, stale-client reload, single-source `TapCard`/`VesselSvg`/`TapWarsBanner`/`FlavorProfile`, `/`, `/taps/:id/story` (`likes` added; `history` stripped), `/party/:code` (incl. merged BJCP UI), `/admin/login`, guest `/t/:number` 302, A11y, privacy leak tests, Public E2E                                                                                                                                                    | Implemented in PR 2          |
| **PR 3**   | Admin Foundation (`client/admin` Core)         | `refactor/preact-admin` | `<LocationProvider scope="/admin">`, 7-section landscape rail (`Home`, `Taps`, `Beers & Pipeline`, `Events`, `Insights`, `Display Studio`, `Hardware & Settings` + `Sandbox`), `GET /api/admin/session`, canonical error contract (`400/401/403/404/409/413/422/429/500`), `Idempotency-Key`, `X-Tapboard-Workspace` mismatch (`409`) + switch abort/reset, single `/api/admin/events` store + server close on expiry/PIN change, `EventSource` error session probe, single opaque `401` PIN curtain, `403` CSRF refresh, A11y baseline, Admin `/t/:number` & `/k/:number` routing | Implemented in PR 3          |
| **PR 4.1** | Admin Section: `Home`                          | `refactor/preact-admin` | `/api/admin/overview` + signed-in Home, shared error and 404 pages, and Live and Simulation parity coverage                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Implemented in PR 4.1        |
| **PR 4.2** | Admin Section: `Taps` & Scale Check            | `refactor/preact-admin` | `/api/admin/taps/*`, mounted-only `/api/admin/scales/events` SSE tick stream, Tap Detail, Swap, Scale Check, Maintenance + E2E                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Implemented in PR 4.2        |
| **PR 4.3** | Admin Sections: `Beverages`, `Keg Room` & Kegs | `refactor/preact-admin` | JSON views and actions under `/api/admin/beverages/*`, `/api/admin/keg-room/*`, `/api/admin/kegs/*` and `/api/admin/fills/*`, Brewfather linking and candidates, recipe file import, tastings, Weighing, the PR 4.2 follow-ups + E2E                                                                                                                                                                                                                                                                                                                                               | Implemented in PR 4.3        |
| **PR 4.4** | Admin Section: `Events`                        | `refactor/preact-admin` | `Events` with Tastings, BJCP Judging, Tap Wars and Mystery Taps: JSON views and actions under `/api/admin/{tastings,judging,tap-wars,mystery-taps,tasting-parties}/*`, tasting parties apart from BJCP judging sessions, host controls and presentation + E2E                                                                                                                                                                                                                                                                                                                      | Implemented in PR 4.4        |
| **PR 4.5** | Admin Section: `Display Studio`                | `refactor/preact-admin` | `/api/admin/display/*`, CSP-safe `/admin/display/preview` iframe (0 SSE; `postMessage` origin+source verified; `<link>` updates; phone, tablet and TV), a Tap order for the guest dashboard with Move Up/Down (schema 11) + E2E                                                                                                                                                                                                                                                                                                                                                    | Implemented in PR 4.5        |
| **PR 4.6** | Admin Section: `Hardware & Settings`           | `refactor/preact-admin` | Connections, Equipment, System and Activity log under Hardware & Settings, and the simulator under Sandbox: JSON views and actions, one Transport → Mapping → Binding editor with the Live Payload Inspector and one Test button, one-time display of keys, ADR-0010 scenarios `a`–`h` + E2E                                                                                                                                                                                                                                                                                       | Implemented in PR 4.6        |
| **PR 4.7** | Guest Scripts & Last Eta Pages                 | `refactor/preact-admin` | Guest tasting and judging forms as JSON at the same addresses and in Preact, the BJCP print sheet in Preact (loaded on demand), a plain not-found page without Eta or a script, both soak items, Insights hidden, and the tests of old form posts moved to the JSON actions                                                                                                                                                                                                                                                                                                        | Implemented in PR 4.7        |
| **QC**     | Review of the whole branch against `main`      | `refactor/preact-admin` | Report-only review of PR 0–4.7 in five passes: foundation and security, data and contracts, public and guest pages, Admin, completeness and tests. 32 findings are fixed, 6 stay as they are, and the [decisions](#owner-decisions-made-for-the-qc) are recorded                                                                                                                                                                                                                                                                                                                   | Implemented in the QC PR     |
| **PR 5**   | Deletion, then test clean-up                   | `refactor/preact-admin` | Part A deletes the old templates, scripts and form posts, with no change in behavior ([what was deleted](#pr-5-what-was-deleted)). Part B makes the tests faster without losing a rule: fewer waits, no test twice, real services in place of fakes, and three parts side by side in CI                                                                                                                                                                                                                                                                                            | Implemented in PR 5          |
| **Ship**   | RC Soak, Cutover & Release `v3.0.0`            | `main`                  | Execute Section 5 Cutover Plan (sync with `main`, upgrade rehearsal on sample data, merge `refactor/preact-admin` → `main` as `v3.0.0-rc.1`, empty database on the VPS, 72h real tablet+TV soak, Go/No-Go, release `v3.0.0`)                                                                                                                                                                                                                                                                                                                                                       | In progress                  |

### PR 4.2 Review Follow-Ups

A QC review of `refactor/preact-admin` at `18af5dc` found defects in the shared Admin code that PRs 4.3–4.6 build on. The follow-up change fixed lost updates between devices, session activity, drafts across a lock, reloads during an edit, Scale Check recovery, repeated maintenance, number-field autosave and the Tap tests that still read Eta pages. [ADR-0009](adr/0009-vite-preact-frontend-and-json-api.md) records the resulting rules. The rest is deferred to the PR named here. Mark an item done in the PR that delivers it.

**Before or with PR 4.3 (shared pieces that later sections copy):**

- [x] **Undo:** Eta autosave offered an 8-second Undo, and the Preact Tap forms do not. Restore it once in the shared form. Dropping it needs an owner-approved entry in the parity matrix.
- [x] **Field errors:** show each server error beside its field, linked with `aria-describedby`.
- [x] **Invalid edits:** an invalid value disappears without a word when the operator opens another page. Say so before leaving.
- [x] **Touch targets:** ADR-0009 requires 48px on wall-tablet controls. Admin buttons are 44px, inputs 42px, tabs 40px and switches 24px high.
- [x] **Focus outline:** the whole content area is outlined after each full page load. Keep the focus move and drop the outline on that region only.
- [x] **Navigation:** the rail takes about 290px above the content on a phone, so collapse it there. Link **Taps** straight to the list instead of a page with one button.
- [x] **Alignment:** Home table rows (Tap names sit about 14px low), the breadcrumb indent on tablet and desktop, and spacing on Swap.
- [x] **Identity tab:** the telemetry address breaks inside a word, **Move** and **Take off tap** do not line up, and **Save** buttons sit beside fields that save themselves.
- [x] **Unlock keypad:** the unlock curtain has no keypad, unlike the sign-in page.
- [x] **Scale Check with a keg on it:** the empty step accepted 48.6 lb. Warn when the reading looks like a keg.
- [x] **Conflict replies:** return `{ current, revision }` with a stale-revision `409`, as ADR-0009 specifies.
- [x] **Phone tag page:** add a retry when its first load fails, and use or remove `idleReturnMinutes` in the session reply.
- [x] **Scale step retry:** a step retried after a timeout may report a conflict although it worked (not confirmed). Give the steps an `Idempotency-Key`.
- [x] **Notices in the address:** `?notice=` stays in the address, so a refresh shows an old message again.

**Owner decisions made for PR 4.3:**

- The rail lists Home, Taps, **Beverages**, **Keg Room**, Events, Insights (hidden since PR 4.7), Display Studio, Hardware & Settings and Sandbox. Beverages and Keg Room are separate again, so there is no `Beers & Pipeline` section.
- Physical Kegs belong to Equipment, inside Hardware & Settings. Keg Room keeps its name and holds Filled Kegs and History. All addresses stay the same.
- The grouping of Hardware & Settings was left to PR 4.6, which decided it below.

**Owner decisions made for PR 4.4:**

- **Events** stays one section with four pages: Tastings, BJCP Judging, Tap Wars and Mystery Taps. Mystery Taps is new and lists every Tap's Mystery switch.
- Casual tastings and BJCP judging are separate. A new party is a tasting party or a judging session, never both. Parties that already hold both keep working and appear in both places.
- A BJCP party is called a **judging session** in Admin and on guest pages. Addresses and stored data keep their names.
- Unfinished solo and host scoresheets and the judge profile stay on the device. [ADR-0009](adr/0009-vite-preact-frontend-and-json-api.md) records the exception.
- Admin's live discussion controls are dropped until `v3.1.0`. The domain code, the tests and the tables stay. PR 4.7 dropped the guests' script too.

**Owner decisions made for PR 4.5:**

- **Tap order** is part of `v3.0.0`, with schema 11. One order serves every screen and changes only the guest dashboard. Admin lists, phone tags, device addresses and `/api/v1/state` stay in number order. An upgrade moves nothing, a hidden Tap keeps its place, and a new Tap goes last. **An order for each screen is required in `v3.4.0`.**
- The preview is an iframe with three sizes: phone, tablet and TV. It shows the real Taps as guests see them, on both Default theme and This display. Scene presets stay in `v3.4.0`.
- **This display** keeps its choices in the browser.
- The console uses Admin's own palette again. Since PR 3 it had followed the public theme.
- **Display Studio** opens `/admin/display` from the menu. `/admin/sections/display` leads there.

**Owner decisions made for PR 4.6:**

- **Hardware & Settings** opens into Connections, Equipment, System and Activity log, as Events does. Equipment keeps its Kegs and Other equipment tabs. **Sandbox** opens the simulator directly. All addresses stay the same.
- It is one PR. The proposed split was not made.
- The **Live Payload Inspector** lists the last message's fields, maps one with a click and shows the outbound preview, and nothing more. Text values are never kept, so a text field shows only its type. [ADR-0010](adr/0010-open-connectors.md) records this.
- A new key is shown once and never stored, also not for a retry. Secrets and PINs are never kept as drafts across a lock. [ADR-0009](adr/0009-vite-preact-frontend-and-json-api.md) records both.
- Settings that stored no revision are checked for a newer change as well, without a migration.
- The [parity matrix](v3-admin-parity-matrix.md) lists the approved drops.

**Before the hardware soak:**

- [x] Guest pages request the Admin session on each load and log a `401` in the console. The soak requires zero console errors. (PR 4.7: `/api/admin/display/access` answers `200` with `signedIn`.)
- [x] Two new builds within 30 seconds left a guest page without live updates. (PR 4.7: the page shows **Offline** and asks for the reload again until it happens.)
- [ ] Verify real scales, NFC tags, the wall tablet and TV, a screen reader, long live connections and a full BJCP judging round.
- [ ] Tick the Start Gate boxes in Section 3, or record why they stay open. The off-server database copy is no longer needed, because production starts from an empty database.

**Owner decisions made for PR 4.7:**

- PR 4.7 comes before PR 5, and a QC review of the whole branch comes between them. It is one PR.
- Guest forms send JSON to the same addresses, because a guest's cookies are sent only under `/party/<code>`. The form posts of guest pages from before the update stayed until PR 5.
- The print sheet is a Preact page that is loaded on demand. Its addresses and print options stay.
- The not-found page is plain server HTML in the shared theme, without a script.
- `preference-bootstrap.js` and `public-reload.js` stay static files. They run before, or without, the app's own code.
- The guests' live discussion script is dropped. No guest page had drawn its controls since PR 2. The release flag, the guest routes, the domain code, the tables and the tests stay. This changes the PR 4.4 decision to keep the guest code. The [`v3.1.0` checklist](development.md#deferred-live-discussion-checklist) names the commit that still has the script.
- The tests of old Admin form posts and live saves now use the JSON actions. PR 5 deletes the old code and the tests that remain for it. An Admin page from `v1.2.0` that is still open after the update then says that a live save could not be saved. Its forms with a button lead to **Open this page again** and lose what was typed. Nothing is half-saved, and a reload fixes it.
- **Insights** is hidden until `v3.4.0`, together with its address.
- A print address that the guest can't open answers a normal page instead of raw JSON.
- A screen that still shows `v1.2.0` doesn't notice the update, so the cutover plan reloads each screen once by hand.
- PR 5 also revisits the tests. Each part of the browser tests has a limit of 15 minutes.

#### Owner decisions made for the QC

- The fixes are one PR, and PR 5 follows it.
- A click on a link, a search or **Back** waits up to three seconds for a save that is on its way. An accepted save opens the page, and a refused one stays with its error. Without an answer, Tapboard asks **Leave without saving?**
- The old form posts of an Admin page that is still open from before the update are not restored. The [parity matrix](v3-admin-parity-matrix.md#qc-old-pages-and-accepted-differences) says what such a page gets.
- The vote button of a Tap War is 48px high where the card has room, and 32px in a short window.
- On Deck moves at 18 pixels a second again.
- Simulation shows a flow meter that counts pulses. It has no sample of a custom Tap order.
- A refused scoresheet shows the reason beside its field, for guests and for the host.
- These stay as they are: moving a keg on On Deck and replacing a token or a secret header don't check a revision, and the sample workspace's telemetry sources can be changed.

**Public bundle:** moving the guest forms into the client made the total smaller, because the limit had always counted the old scripts too. It is 44,316 of 50,000 bytes, and the scoresheet, the guest pages and the print sheet load on demand.

### PR 5: What Was Deleted

Part A deleted the Eta templates in `views/`, the renderer, 12 scripts in `public/js/`, the form posts of old Admin and guest pages, and the `eta` dependency.

- `preference-bootstrap.js` and `public-reload.js` stay, because the new pages load them. Sign-in, sign-out, votes and ratings still send forms.
- A form from a page that was open before the update gets "Open this page again" (410).
- The tests of the old pages went with them. The glass animation, a silent connection, **Needs attention**, a vote whose refresh fails, and links in Admin are tested on the new pages.
- The owner dropped two checks with the old pages: the "1 serving" wording, and the help texts for **Required** and the key ID.

Part B deleted no rule. It merged 20 browser tests into others that check the same, and moved the checks of three test files on fake services (`admin-web-qc`, `outbound-http` and `admin-tap-card-display`) to tests on the real application. The PR lists each one with the test that holds it now.

| On one computer | Before part B      | After              | In three parts |
| --------------- | ------------------ | ------------------ | -------------- |
| Browser tests   | 350, 840 seconds   | 330, 615 seconds   | 285 seconds    |
| Unit tests      | 1,969, 170 seconds | 1,985, 130 seconds |                |

### Post-`v3.0.0` Minor Releases (`3.x` from `main`)

| Release                | Scope                                                                 | Key Guardrails                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| :--------------------- | :-------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **`v3.1.0`**           | **Guided First-Time Setup, Auth Overhaul, Daily Wizards & Safe Undo** | [ADR-0011](adr/0011-guided-first-time-setup-auth-and-device-pairing.md) Day-0 bootstrap & auth overhaul: managed `/app/data/secret.key` (`0600`, fresh-DB-only auto-generation, env override, System backup reminder), SQLite-confirmed `Origin` (env override), startup-log setup code + `/setup#code=...` fragment claim, minimal 3-step Setup Wizard (Claim → Taproom Basics → Bulk N-Tap Creator), `≥ 10`-char Admin Password + optional 4–6 digit Quick-Unlock PIN on trusted browsers, Trusted Devices list/revoke, grandfathered 4-digit PIN upgrade banner, and `recover-admin.ts`; plus split-pane Tap/Swap Wizards, 1-Tap Quick Kick, persisted **Line Cleaning Mode** (hard auto-expiry timeout 45m–2h, alert suppression, automatic epoch close + detector re-baseline on exit), **Reversible Swap/Kick Undo** (30s `deliver_after` grace delay), and optional live BJCP judge discussion rounds.                                           |
| **`v3.2.0`**           | **Hands-Free Weighing & 3-Tier Live Diagnostics Studio**              | Hands-free weighing lock using **sample count + sensor `measuredAt` span/age + spread tolerance** (not naive 3s wall clock; flags upstream smoothing lag); 0 ms client-side Pour-Replay "What-If" over `src/shared/telemetry/detector.ts`; Symptom Troubleshooting Playbooks; lazy-loaded chunk.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **`v3.3.0`**           | **Smart Cellar Pipeline & Draft Line Calculator**                     | 4-column Brew-to-Tap pipeline using accessible **"Move to…"** stage controls (zero DnD library), Conditioning Countdowns, Packaging Checklist, Draft Line Balancing & Carbonation PSI Calculator fed by bundled BJCP 2021 style ranges (`src/shared/tasting/styles.ts`, showing BJCP copyright/permission credit) + a **separate named static CO₂ volume reference table** (BJCP 2021 guidelines omit numeric CO₂ volumes), plus Guided Events touch UX polish.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **`v3.4.0`**           | **Rich Display Studio, Screen Pairing, Insights & Offline Utilities** | Display Studio Scene Presets, **a Tap order for each screen** (v3.0.0 has one order for every screen), Live Connected Screens Manager, and [ADR-0011](adr/0011-guided-first-time-setup-auth-and-device-pairing.md) Device-First Screen Pairing (`/pair` 8-char code + QR, IP/browser verification, Display-only default, Password-confirmed promotion to Trusted Wall Tablet); pure-Preact SVG Insights dashboards (`src/shared/forecasting/forecast.ts`, cleaning calendar, pour heatmap, keg yield; lazy-loaded); **Offline PNG Taplist Export**, **Offline Printable QR/NFC Label Studio** (using already-installed `qrcode-generator@2.0.4`), **Config Snapshots & 1-click rollback**, and **Safe Staged-Boot Backup/Restore** (fresh Admin credential required; verify & stage `/app/data/restore.pending.sqlite3` → clean exit → pre-open boot hook takes `VACUUM INTO` safety backup, swaps DB, deletes `-wal`/`-shm`, runs forward migrations). |
| **Backlog (Deferred)** | **External Commercial Beer APIs**                                     | Untappd BYO key, Open Food Facts barcode scan, Open Brewery DB lookup — kept out of `3.x` roadmap unless explicitly requested by the owner.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

---

## 2. Settled Owner Decisions & Versioning Hygiene

### Settled Owner Decisions (Do Not Re-Litigate)

1. **Current BJCP / `flavor-v5` work releases from `main` into production first.** The refactor starts after.
2. **Open Connectors are part of `v3.0.0`** (PR 1 backend gaps + PR 4.6 unified Connector UI), not a later project.
3. **JavaScript is required on every page**, including guest tasting / BJCP party. Do **not** build no-JS fallbacks.
4. **BJCP permission is granted** for the 2021 beer, 2026 mead and 2025 cider guidelines (confirmed by the operator on 2027-01-02). Do **not** add a permission gate; display the copyright and permission credit of each in the app.
5. **Taplist.io scope (`ADR-0010` #4g):** Generic webhook `PUT`/`PATCH` + path-only URL templates (`{{tap.number}}`) for keg-level updates; stateful multi-step catalog sync stays out of scope (Home Assistant / n8n / Node-RED).
6. **Public Story `history` (`ADR-0009` #17):** Strip `history` completely from `GET /api/public/taps/:tapId/story`; serve pour history exclusively under `/api/admin/taps/:id/*`.
7. **`v3.0.0` cutover bar:** Ship `v3.0.0` at 1:1 parity + the Admin sections decided for PR 4.3 (Home, Taps, Beverages, Keg Room, Events, Display Studio, Hardware & Settings, Sandbox; Insights follows in `v3.4.0`) + Open Connectors, then land Wizards/Studios in `v3.1.0`–`v3.4.0` from `main`.
8. **Offline utilities kept in `v3.4.0`:** Keep Offline PNG Taplist Export, Offline QR/NFC Label Studio, and Config Snapshots on the `3.x` roadmap (`v3.4.0`); external commercial APIs stay in backlog.
9. **Guided Day-0 setup, Password/Quick-Unlock auth, and Screen Pairing (`ADR-0011`):** Ship zero-friction first-time setup (managed `secret.key`, confirmed SQLite `Origin`, startup-log setup code, 3-step wizard, Admin Password + optional 4–6 digit Quick-Unlock PIN, Trusted Devices, grandfathered PIN upgrade banner, and `recover-admin.ts`) in `v3.1.0`, and defer device-first `/pair` screen pairing for Fire TVs and wall tablets to `v3.4.0` alongside Display Studio Scene Presets & Live Connected Screens Manager.

### Decoupled Versioning Hygiene

| Concern                     | Canonical Identifier                                                                                                                             | Rule                                                                                                 |
| :-------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------- |
| **App Release**             | SemVer (`v3.0.0`, `v3.1.0`, …) on `refactor/preact-admin`                                                                                        | Never use a bare `v3` branch name.                                                                   |
| **Sensory / Flavor Engine** | Explicit `flavor-vN` (active at `2f41aaee`: **`flavor-v5`** — `modelVersion: "recipe-flavor-5"`, `CATALOG_VERSION: "tapboard-flavor-catalog-5"`) | Never refer to bare `v4`/`v5`; always prefix `flavor-vN`.                                            |
| **Feature Specs & ADRs**    | Topic-prefixed (`bjcp-judging-r4`, `ADR-0009`, `ADR-0010`, `ADR-0011`)                                                                           | Match `docs/adr/00XX-<slug>.md`.                                                                     |
| **SQLite Schema**           | Monotonic integer `CURRENT_SCHEMA_VERSION`                                                                                                       | At the Start Gate, `8` in `src/infrastructure/database/migrations.ts`. Append-only forever; one-way. |

---

## 3. Pre-Refactor Start Gate (Before Cutting `refactor/preact-admin`)

The operator confirmed the Start Gate for PR 0. The branch was cut from `main` at the verified
`v1.2.0` Git tag, commit `5b948664addede90fa5f1cd1567e24b844ae1562`, schema `8`.
The source reports `modelVersion: "recipe-flavor-5"` and `CATALOG_VERSION: "tapboard-flavor-catalog-5"`.
Production deployment and the off-server database copy are recorded by the operator.

Start Gate record:

- [ ] **BJCP Judging & finalized `flavor-vN` work is tagged, released, and running cleanly in production.**
- [ ] **Production Baseline Recorded:**
  - Released app version / git tag: `v1.2.0`
  - Release commit SHA: `5b948664addede90fa5f1cd1567e24b844ae1562` _(pre-BJCP audit baseline: `2f41aaee4f8e243c41935b5ea6e5463cd16d7d23`)_
  - Release `CURRENT_SCHEMA_VERSION`: `8` _(pre-BJCP baseline: `6`)_
  - Release `modelVersion` and `CATALOG_VERSION`: `recipe-flavor-5` and `tapboard-flavor-catalog-5`
- [ ] **Production DB Copy Captured:** Verified `VACUUM INTO` copy of the live production database stored off-server for `v3.0.0` upgrade rehearsals.
- [ ] **Post-BJCP Merge Parity Audit (4 Locked Defaults):**
  1. Atomic Host Publish only (zero pre-reveal aggregate/median leaks in guest JSON or SSE).
  2. Soft-exclude with 1-tap pre-decision Restore back to `pending_review`.
  3. Per-beer / per-round two-judge consent with zero cross-beer carry-over.
  4. Live judge discussion rounds remain deferred to `v3.1.0` unless already shipped in the production release.
- [ ] **Public Contract Closure Before Freeze:**
  - PR 2 adds `likes` to `GET /api/public/taps/:tapId/story` as a nonnegative count.
  - `PublicStoryView.sensory` is frozen as a deprecated read-only compatibility field through `v3.0.0` (eligible for removal in `v3.1.0`; `flavorProfile` + `flavor` are canonical `flavor-v5` fields).
  - The internal Story history is stripped from `GET /api/public/taps/:tapId/story` in PR 2; pour history moves strictly under `/api/admin/taps/:id/*`.

---

## 4. Branch Sync Policy, Migration Ownership & CI

- **CI on `refactor/preact-admin` (Verified):** `.github/workflows/rebuild-guardrails.yml` triggers on `pull_request:` with no `branches:` filter; `check`, `e2e`, `production-container`, and `production-container-arm64` run automatically on every PR targeting `refactor/preact-admin`.
- **Sync Cadence:** Merge `main → refactor/preact-admin` **weekly** and **immediately after any `main` hotfix or release**.
- **PR 4.5 migration:** Schema 11 (`tap-display-order`) adds `taps.display_order`. `main` is still at schema 8. The production-container smoke check expects schema 11.
- **PR 3 migration:** Schema 10 adds the bounded Admin action replay table. Latest `main` is schema 8 at `b4390ea`. The fetched integration tip `3949149` contains PR 2 and schema 9. The independent production-container smoke check expects schema 10.
- **PR 2 schema check:** Latest `main` was schema 8 at `b4390ea`. The integration branch already contains PR 1’s schema 9. PR 2 does not add a migration.
- **PR 1 migration:** Schema 9 adds unbound and line signal bindings. The latest `main` schema at assignment was 8 (`5b94866`).
- **Migration Number Ownership:** **`main` exclusively owns sequential `CURRENT_SCHEMA_VERSION` integers until `v3.0.0` RC freeze.**
  - Any schema migration introduced on `refactor/preact-admin` (e.g., PR 1 connector metadata, PR 3 idempotency keys) is renumbered monotonically above `main`'s latest `CURRENT_SCHEMA_VERSION` whenever `main` merges in, updating `test/fixtures/production-container-smoke.mjs` in the same sync commit.
  - During the `v3.0.0` RC soak window, `main` freezes schema migrations.

---

## 5. `v3.0.0` Cutover, Hardware Soak & Rollback Plan

The order matters: migrations are one-way, and the release workflow runs on `main` only. The operator decided on 2027-01-02 that production starts `v3.0.0` from an empty database, so nothing of `v1.2.0` is carried over there. Other installations still upgrade in place, as [operations](operations.md#update) describes.

1. **Bring `main` into `refactor/preact-admin`** in a small pull request, merged with a merge commit. A squash would lose the link to `main`, and the same conflict would return in the next step.
2. **Rehearse the upgrade on sample data,** before anything reaches `main`:
   - Build the production image from the branch, and fill a database with the Simulation of the published `1.2.0` image. Run every container without a network.
   - Restore a backup of it into `1.2.0` and into the new image. `src/operator/restore.ts` upgrades the database without starting Tapboard, so nothing else changes it.
   - Every table has the same rows before and after in the columns that `1.2.0` had.
   - The new image starts with schema 11, and its Admin and guest views answer.
   - `1.2.0` refuses the upgraded database, and starts again from the backup.
   - Sample data has no saved passwords or tokens. `test/database.test.ts` covers those ("ADR-0010 upgrades schema 8 bindings, authorities, and credentials in place").
3. **Release Candidate (`v3.0.0-rc.1`):**
   - Merge `refactor/preact-admin` into `main` as one commit with version `3.0.0-rc.1`, and release it with the [release workflow](development.md#releases). It tests the image on amd64 and arm64. Only its exact tag is published, never `latest`.
   - From then on the workflow refuses every lower version. `1.2.0` stays available, but a repaired `1.2.1` would have to be [built by hand](operations.md#build-it-yourself) from its tag.
4. **Empty Database on the VPS:**
   - Stop `1.2.0`. In `compose.yaml`, set the new version in the `image:` line and give the volume a new name, with `name: tapboard-data-v3` under `tapboard-data:` in the `volumes:` section at the end. Then run `docker compose pull` and `docker compose up -d`.
   - The volume of `1.2.0` stays untouched and is the way back. Never use `down --volumes`.
   - [Set the PIN](operations.md#initialize-and-update), then set up the Taps, Kegs, Beverages and connections again. Devices need their new keys. NFC tags keep working for the same Tap and Keg numbers.
5. **Real Hardware Soak (72 Hours, from the end of the setup):**
   - The candidate replaces `1.2.0` on the VPS, so the NFC tags and the screens keep their address.
   - Use the real **wall-mounted landscape tablet**, **TV display**, and a phone scanning `/t/:number` and `/k/:number` NFC tags.
   - Reload each screen once by hand after the switch from `v1.2.0`, because those pages don't notice an update: the wall tablet, the TV and every open phone. Later updates reload by themselves when the browser files changed.
   - Verify live scale/flow telemetry, pour detection, **Test connection**, weighing, >24h SSE stability, Display Studio iframe previews under strict CSP, and zero `securitypolicyviolation` or console errors. Testing a webhook sends a real request with sample identifiers, so leave out a receiver that would store it.
   - Test the stale-client `buildId` reload and a full BJCP judging round on a development container. An update from `rc.1` to `3.0.0` with the same browser files doesn't reload a screen, and needn't.
   - A bug in data, pours, live updates, sign-in or privacy means a new candidate and 72 hours again. Wording or looks mean a new candidate and 24 hours more. The operator decides which it is.
6. **Go / No-Go Checklist:**
   - [x] Upgrade rehearsal from `1.2.0` passed on sample data (2027-01-02: no row differs in 78 tables with data, and 242 pages opened without an error).
   - [ ] 72h real tablet + TV soak passed with zero unhandled errors or SSE drops.
   - [ ] The volume of `1.2.0` is still on the VPS.
   - [ ] Someone can reload the wall tablet and the TV once by hand right after the cutover.
   - [ ] 100% of `docs/v3-admin-parity-matrix.md` rows ported or explicitly marked `dropped — owner approved`.
   - [ ] Mystery + unpublished-BJCP leak test suite green across bootstrap, JSON, SSE, and outbound connectors.
   - [ ] CI JS bundle budgets green (`client/public` ≤ 50 KB gz, `client/admin` core ≤ 100 KB gz).
7. **Release `v3.0.0`** from `main` with the same workflow, with release notes written by hand. On the VPS this is an ordinary [update](operations.md#update) that keeps the new database. Take a backup first.

**Rollback on the VPS.** It brings back `1.2.0` with the data it had. What the candidate recorded stays in its own volume.

1. Stop the container: `docker compose stop tapboard`.
2. In `compose.yaml`, set the `image:` line back to `ghcr.io/joe-cole1/tapboard:1.2.0` and remove the line `name: tapboard-data-v3`.
3. Run `docker compose up -d`, and not `start`, which would bring back the version that ran before. Confirm that `GET /healthz` returns `200`, and reload each screen.

An installation that upgraded its database in place goes back with its [backup](operations.md#go-back) instead.

---

## 6. PR 0 Detailed Execution Checklist (Copy-Paste Ready for First Agent)

When executing **PR 0** on `refactor/preact-admin` (after the Start Gate is green):

1. **Accept ADRs & update agent docs first:**
   - Set `Status: Accepted` in `docs/adr/0009-vite-preact-frontend-and-json-api.md` and `docs/adr/0010-open-connectors.md`.
   - Set `Status: Partially superseded by [ADR-0009](0009-vite-preact-frontend-and-json-api.md) (node:http and SSE retained; Eta SSR and zero-build client JS superseded)` in `docs/adr/0003-node-http-eta-ssr-and-sse.md`.
   - Update `docs/adr/README.md` (remove `*(proposed, targeting v3.0.0)*`).
   - Update `CLAUDE.md`, `docs/architecture.md`, `docs/development.md`, and `docs/telemetry-clients.md` so coding agents follow `ADR-0009` and `ADR-0010` throughout PRs 1–5.
2. **Install exact-pinned frontend dependencies & verify peers (`npm ls`):**
   - Add exact versions (no `^`/`>=`): `vite: "8.4.6"`, `preact: "11.1.1"`, `@preact/signals: "2.12.0"`, `preact-iso: "2.12.2"`, `@preact/preset-vite: "2.10.6"`.
   - If any peer conflict surfaces against Preact 11, fall back cleanly to `preact: "10.29.8"` + `@preact/signals: "2.10.0"`.
   - Do **not** install `preact/compat` or any drag-and-drop library.
3. **Three-way TypeScript 7 split:**
   - Create `tsconfig.server.json` (`NodeNext`, `types: ["node"]`, `erasableSyntaxOnly: true`), `tsconfig.shared.json` (`ES2024` only — zero `node`, zero `DOM`), and `tsconfig.client.json` (`Bundler`, `ES2024` + `DOM` + `DOM.Iterable`, `jsx: "react-jsx"`, `jsxImportSource: "preact"`).
   - Wire all three into `npm run typecheck` and `oxlint`.
4. **Physical move to `src/shared/` + transitive purity guardrail:**
   - Physically move pure modules (no barrel re-exports from `src/features/`):
     - `src/shared/telemetry/{detector,detector-config,detector-tuning,flow-detector}.ts`
     - `src/shared/forecasting/{forecast,projections}.ts`
     - `src/shared/scales/weighing.ts`
     - `src/shared/story/{profile,drink-numbers}.ts` and `src/shared/story/flavor/{math,catalog-types,features,engine,recipe-flavor}.ts`
     - `src/shared/tasting/{types,answers,styles,tasting-validation}.ts`, `src/shared/tasting-parties/{answers,comparison}.ts`, plus pure BJCP rubric/scoring calculators
     - `src/shared/display/types.ts`
   - Keep `src/features/story/flavor/sourced.ts` (`node:fs`) and `src/features/display/palette.ts` (`node:crypto`) strictly server-only.
   - Update `scripts/check-architecture.sh` to enforce transitively that `src/shared/**` imports only `src/shared/**` and `client/**` imports only `client/**` and `src/shared/**`.
5. **Vite 8 config, `/assets/app/` prefix, Origin-safe dev proxy & manifest allowlist:**
   - Configure `vite.config.ts` with `base: "/assets/app/"`, dual entries (`client/public`, `client/admin`), `manifest: true`, and dev server on `:5173` proxying all non-Vite routes (`/`, `/admin/*`, `/taps/*`, `/party/*`, `/t/*`, `/k/*`, `/api/*`, `/assets/*`, `/healthz`) to `http://127.0.0.1:3000` with `changeOrigin: false` (paired with `TAPBOARD_EXTERNAL_ORIGIN=http://127.0.0.1:5173` + `TAPBOARD_VITE_DEV=1`).
   - Update `src/infrastructure/http/static-assets.ts` to read Vite's `manifest.json` at startup and register hashed `/assets/app/*` chunks with `Cache-Control: public, max-age=31536000, immutable`.
6. **3-Stage Distroless `Dockerfile` & `Dockerfile.dev`:**
   - `Dockerfile`: `client-builder` (`npm ci --ignore-scripts` + `npm run build:client`) → `server-deps` (`npm ci --omit=dev --ignore-scripts`, preserving `better-sqlite3@13.2.0` bundled Node-API prebuilds) → `gcr.io/distroless/nodejs24-debian13:nonroot` (`USER 1000:1000`, root-owned read-only `/app`, writable `/app/data`).
   - `Dockerfile.dev`: run `npm run build:client` during image build so `:3000` works standalone.
7. **CSS `@layer` order, strict CSP, bundle budget & Playwright CSP gate:**
   - Ensure `public/css/tokens.css` begins with `@layer tokens, base, components, features;` before any rules.
   - Extend `scripts/check-css.ts` to scan `client/**/*.tsx` and ban string `style="..."` props in TSX (CSSOM object `style={{ ... }}` only).
   - Update `src/infrastructure/http/security/headers.ts` with complete production CSP (`default-src 'self'; base-uri 'self'; frame-ancestors 'none'; object-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-src 'none'; form-action 'self'`, relaxing only `frame-src 'self'` on `/admin/display*` and `frame-ancestors 'self'` + `X-Frame-Options: SAMEORIGIN` on `/admin/display/preview`).
   - Add `scripts/check-bundle-size.ts` to `npm run check` (`client/public` ≤ 50 KB gz hard cap, `client/admin` core ≤ 100 KB gz hard cap).
   - Update `npm run test:e2e` to run `npm run build:client` first and add a Playwright `securitypolicyviolation` smoke test.
8. **Commit `docs/v3-admin-parity-matrix.md`:**
   - Inventory 100% of current Admin routes, forms, settings, empty states, and error states across `src/features/web/admin/` (42 files) and `views/admin/` (58 files), mapping every row to PR 4.1–4.6 or marking `dropped — owner approved`.
