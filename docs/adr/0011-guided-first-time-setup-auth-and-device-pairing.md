# ADR-0011: Guided First-Time Setup, Password Auth, Managed Key Bootstrap, and Device Pairing

- Status: Proposed (targeting `v3.1.0` for Day-0 setup and Admin auth overhaul; `v3.4.0` for `/pair` screen pairing)
- Date: 2026-12-29
- Audited baseline: `refactor/preact-admin` @ `2065a9bc160b6c3498db50d7370cb7c6b9ae2962` (`main` @ `5b948664addede90fa5f1cd1567e24b844ae1562`, `package.json` `1.2.0`, `CURRENT_SCHEMA_VERSION = 9`)
- Amends: [ADR-0006](0006-security-authentication-and-degraded-operation.md)
- Implementation roadmap: [docs/v3-preact-roadmap.md](../v3-preact-roadmap.md)

> **Lifecycle rule:** `docs/adr/0006-security-authentication-and-degraded-operation.md` MUST NOT be marked superseded while this ADR is `Proposed`. Update its status and cross-reference when `ADR-0011` is accepted and implemented in `v3.1.0`.

## Context

Starting a fresh Tapboard container today requires three manual, error-prone operator steps before Admin works:

1. **Manual encryption key generation:** Running without `TAPBOARD_SECRET_KEY` logs `secrets.key_missing` at startup and disables encrypted integration credential storage until the operator generates a 43-character base64url key, puts it into an env file, and recreates the container.
2. **Mandatory external origin env var:** Running without `TAPBOARD_EXTERNAL_ORIGIN` causes `validateMutationOrigin` (`src/infrastructure/http/security/origin.ts`) to reject every Admin `POST`—including `/admin/login`—with a generic failure.
3. **CLI stdin PIN bootstrap:** Setting the initial Admin PIN requires SSHing into the host and piping a 4-digit PIN over non-TTY stdin into `docker exec -i <container> node src/operator/reset-pin.ts` (or `docker compose exec -T`).

Beyond Day-0 friction, the single 4-digit Admin PIN (`[0-9]{4}`) from [ADR-0006](0006-security-authentication-and-degraded-operation.md) has weak offline resistance for internet-facing VPS deployments, while typing a strong password on a wall-mounted tablet or Fire TV remote is painful. Tapboard needs a zero-friction browser first-time setup that stays safe on public VPSes, a stronger primary Admin credential paired with wall-tablet ergonomics, and a clean device-pairing pattern for dedicated displays and tablets.

## Decision

### Part 1 (`v3.1.0`): Zero-Friction Day-0 Bootstrap & Admin Auth Overhaul

#### 1. Managed `secret.key` Bootstrap

- `TAPBOARD_SECRET_KEY` (environment variable) always takes precedence when configured, preserving full backwards compatibility with [ADR-0006](0006-security-authentication-and-degraded-operation.md) and external secret managers.
- When `TAPBOARD_SECRET_KEY` is unset, Tapboard looks for `/app/data/secret.key` (or `<database-dir>/secret.key`, mode `0600`, same 32-byte unpadded base64url format).
- If neither exists **and** SQLite contains zero encrypted secret rows and no key-rotation history (a fresh database), Tapboard atomically generates and persists `secret.key` (`0600`) at startup.
- If encrypted secrets or rotation history already exist in SQLite and no key is supplied (for example, a restored backup without its key), Tapboard MUST NOT generate a replacement key; it stays in safe degraded mode (`secrets.key_missing`) and directs the operator to restore the matching key.
- Database backups continue to exclude `secret.key`. When Tapboard is running on a managed `secret.key` file, **Admin → System** displays a dismissible backup reminder with a **Copy / Download key backup** action. Key backup stays out of the first-time setup wizard to keep onboarding minimal.

#### 2. Confirmed Site URL (`Origin`) in SQLite

- `TAPBOARD_EXTERNAL_ORIGIN` (environment variable) always overrides any database value when set.
- When `TAPBOARD_EXTERNAL_ORIGIN` is unset on an unclaimed instance, `/setup` detects the browser's `Origin` (validating `http:` or `https:` with no path/query/userinfo), asks the operator to confirm it during Claim, and saves it in SQLite.
- Operators can update the saved `Origin` later in **Admin → System**.
- If the browser's `Origin` does not match the configured or saved `Origin` (for example, after moving from a LAN IP to an HTTPS domain), `/admin/login` surfaces a clear diagnostic message pointing to the `TAPBOARD_EXTERNAL_ORIGIN` environment override and CLI recovery.

#### 3. One-Time Startup Setup Code & Unclaimed Instance Behavior

- When no Admin credential exists in SQLite at startup, Tapboard generates an in-memory one-time setup code (`XXXX-XXXX-XXXX`, Crockford base32 without ambiguous characters, ~60 bits of entropy) and logs both the typable code and a clickable setup URL using a **URL fragment** (`/setup#code=XXXX-XXXX-XXXX`).
- Using a URL fragment ensures reverse-proxy access logs never capture the setup code. Client JavaScript reads `location.hash` to pre-fill the code input and immediately clears the hash via `history.replaceState`. Claiming always requires an explicit `POST` so link previewers or crawlers cannot consume the code.
- The startup setup code lives in memory only, regenerates on container restart while unclaimed, locks after 5 failed attempts (requiring a container restart to issue a new code), and is destroyed atomically upon claim.
- While unclaimed:
  - `GET` and `HEAD /healthz` continue returning `200` healthy so Docker and reverse-proxy readiness checks pass.
  - `/admin` and `/admin/*` redirect to `/setup`.
  - Public `/` renders a clean _"Tapboard isn't set up yet"_ holding screen with a **Start setup** button.

#### 4. Minimal 3-Step First-Time Setup Wizard

1. **Step 1 — Claim (required, pre-auth):** Enter or verify the startup setup code, confirm the detected site URL (`Origin`, read-only if set by `TAPBOARD_EXTERNAL_ORIGIN`), and create the **Admin Password** plus optional **Quick-Unlock PIN**. Submitting atomically claims the instance, destroys the setup code, and signs the browser in (`HttpOnly` session, recognized-browser, and CSRF cookies).
2. **Step 2 — Taproom Basics (post-auth, skippable):** Set the Tapboard name, timezone (pre-filled from browser detection), and measurement units (US or Metric).
3. **Step 3 — Bulk N-Tap Creator (post-auth, skippable):** Pick the initial tap count and optionally name each tap (absorbing the `v3.1.0` First-Run bulk N-Tap checklist), then enter Admin Overview.

Connections, Brewfather setup, and managed key backup remain in Admin rather than extending the wizard.

#### 5. Admin Auth Evolution, Trusted Devices & Seamless Upgrades

- **Primary Admin Password:** Required for sign-in on unrecognized browsers. Minimum 10 characters, passphrase-friendly with full Unicode support and no arbitrary character-class rules, stored using versioned `scrypt` and protected by persistent atomic SQLite throttling.
- **Optional Quick-Unlock PIN:** 4 to 6 ASCII digits (`^[0-9]{4,6}$`), usable only on **trusted/recognized browsers** (devices that have signed in once with the full Admin Password, or paired as Trusted Wall Tablets in `v3.4.0`). On a trusted browser, the Quick-Unlock PIN unlocks all Admin pages for wall-tablet convenience.
- **Trusted Devices in Admin → System:** Lists recognized browsers/devices (label, browser/OS summary, created and last-seen timestamps) with individual revoke and "Revoke all devices" actions. This table and UI form the direct foundation for `v3.4.0` screen pairing without speculative pairing code in `v3.1.0`.
- **Upgrading existing installs (`v1.x` / `v3.0.0` → `v3.1.0`):** Existing 4-digit PIN verifiers remain valid after upgrade so no live VPS is ever locked out. Operators sign in with their existing PIN and see a dismissible Admin banner prompting them to set an Admin Password (with an option to keep their existing 4-digit PIN as their Quick-Unlock PIN).

#### 6. Lockout Recovery (Replaces `reset-pin.ts`)

- `node src/operator/recover-admin.ts` replaces stdin-piped `reset-pin.ts` for operator recovery (callable via plain `docker exec <container> node src/operator/recover-admin.ts` with no `-i` stdin piping).
- Running `recover-admin.ts` revokes all active Admin sessions, clears sign-in throttles, writes a short-lived single-use hashed recovery code to SQLite (with a 5-attempt lockout so the already-running HTTP server honors it immediately without a container restart), and prints the recovery code and `/setup#code=...` link to stdout.
- Completing browser recovery sets a new Admin Password (and optionally re-confirms the SQLite-stored `Origin` if the operator moved domains) without touching taproom data, recipes, pours, or stored integration credentials.

---

### Part 2 (`v3.4.0`): Device-First Screen Pairing (`/pair`)

Built directly onto the `v3.1.0` **Devices** model alongside `v3.4.0`'s **Display Studio Scene Presets & Live Connected Screens Manager**, following the RFC 8628 Device Authorization pattern:

- **Device-first flow:** A Fire TV, kiosk display, or wall tablet opens `/pair`. The server issues a high-entropy polling secret stored only in an `HttpOnly` cookie on the screen, while the screen displays a short-lived 8-character code (`XXXX-XXXX`, Crockford base32, 10-minute TTL, rate-limited) and a scannable QR code pointing to Admin device approval.
- **Admin approval & least-privilege default:** The operator scans the QR code or enters the code on an already-authenticated device (such as their phone). Admin displays the waiting screen's observed **IP address and browser/OS** (anti-phishing check), lets the operator name it, and approves it as **Display-only (non-admin)** by default—assignable to a Display Studio scene preset. An untrusted screen can never request Admin privileges on its own.
- **Explicit Wall-Tablet elevation:** Either on the approval screen or later in **Admin → System → Devices**, an explicit **"Allow Admin (Quick-Unlock PIN)"** toggle—gated by **Admin Password step-up confirmation** on the approving device—promotes the screen to a **Trusted Wall Tablet**. The tablet stays in Display mode until someone enters the 4–6 digit Quick-Unlock PIN, eliminating password typing on wall-tablet keyboards while keeping guests out of Admin.

## Consequences

- Fresh Docker or Docker Compose deployments go from container start to a working, populated taproom in one browser flow—using only `docker logs` to read the setup code—with zero manual key generation, origin debugging, or stdin piping.
- Existing `v1.x` and `v3.0.0` deployments upgrade cleanly with zero lockout risk and full compatibility for external `TAPBOARD_SECRET_KEY` and `TAPBOARD_EXTERNAL_ORIGIN` configurations.
- `v3.1.0` avoids speculative pairing code while establishing the exact Trusted Devices schema and UI needed for `v3.4.0` Fire TV and wall-tablet pairing.
- Single-household single-admin scope is preserved: multi-user accounts and role hierarchies remain non-goals.
- All schema additions follow append-only SQLite migrations in `src/infrastructure/database/migrations.ts`, and strict CSP (`script-src 'self'`, `style-src 'self'`) remains unchanged.
