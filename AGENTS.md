# Tapboard repository instructions

Tapboard is a self-hosted taproom display for one homebrewing household. It uses Node 24, SQLite,
and a Vite-built Preact frontend. It shows what is on tap, detects pours from keg-scale telemetry, syncs
recipes from Brewfather, computes deterministic flavor guidance, and raises health incidents that
can be delivered to any configured destination.

Use this file for repository rules and workflows. Source code and executable configuration
describe current behavior. Fix or flag documentation that misstates that behavior. Approved
release requirements govern the target behavior. Flag divergences so they can be resolved before
shipping. Read `docs/history/rebuild/` and `docs/adr/` for design history and proposal context.

## Product principles

- Prefer automation over features that need regular manual data entry.
- Keep integrations optional. Tapboard keeps working when Home Assistant, Brewfather, or a
  destination is down.
- Any device can supply data and any destination can receive it. Admin configures each
  connection's field meanings, outputs, timing, formats and filters. Complex logic, such as
  combining conditions over time, still belongs in Home
  Assistant, n8n or Node-RED.
- Upgrade existing databases safely. Real data runs on the operator's VPS.

## Commands

- Install with `npm ci` on Node 24 (`bash scripts/setup-cloud-env.sh` handles Node 24, cached
  `npm ci`, and `TAPBOARD_E2E_CHROMIUM_PATH` for Codex Cloud and Claude Code Cloud; skip
  `playwright install` when that variable is set).
- `npm start` serves http://127.0.0.1:3000 with `GET /healthz` for readiness. The database
  defaults to `data/tapboard-v2.sqlite3`. Set `TAPBOARD_DATABASE_PATH` for a disposable database.
- Iterate quietly with `bash scripts/agent-check.sh` (`npm run check:agent`): parallel static
  gates + git-diff targeted unit tests (falls back to all unit tests when unmapped or shared
  files change). Add `--e2e test/e2e/<spec>.spec.ts` during UI/route iteration (`--max-failures=3`).
- Run `bash scripts/agent-check.sh --preflight` once as a single blocking command before pushing
  or opening/updating a PR: all static gates, whitespace check, all unit tests, and relevant E2E
  specs (auto-escalates to all E2E specs on layout/routing/auth/schema/dep changes, or pass
  `--full-e2e`; includes 1 internal `--last-failed` Playwright retry).
- Underlying CI commands: `npm run check`, `node --test test/<name>.test.ts`, `npm run test:e2e`,
  and `npm run format`. See [docs/development.md](docs/development.md#checks-and-tests) for options.

## Where things live

- `src/application.ts` is the composition root. It builds services and wires cross-feature
  callbacks explicitly. Keep DI containers, service locators and event buses out of it.
- Within `src/features/<feature>/`, `service.ts` owns behavior and `repository.ts` or
  `repositories/` owns all SQL. Use `*-validation.ts`, `types.ts`, and `routes.ts` for the rest.
- `telemetry/` receives `/api/v1/telemetry` (contract in `openapi/telemetry-v1.json`).
  `src/shared/telemetry/detector.ts` is the pure pour detector for pours, forecasts and `health/` incidents.
- `signals/` maps a device's JSON to `telemetry/` readings. Inputs include `/api/v1/webhooks`
  (contract in `openapi/json-webhook-v1.json`), device addresses (`polling.ts`), Home Assistant
  sensors (`home-assistant.ts`) and MQTT topics (`mqtt.ts`).
- `equipment/` handles sensors that belong to no Tap. Mappings feed the sensor data and
  `health/` handles alerts.
- `events/` builds outbound envelopes. `outbox/` queues them for `outbound/` to send through
  Home Assistant, webhooks or MQTT. `outbound/live-state.ts` sends live state separately from
  the outbox and keeps it in memory.
- `connectors/` registers connection kinds, their status words, Test and history. Each kind's own
  feature still owns its settings and secrets.
- `beverages/brewfather/` handles Brewfather. `src/shared/story/flavor/` houses pure flavor functions.
  Follow `.claude/skills/flavor-catalog/SKILL.md` to add or update a catalog ingredient from a
  name and data sheet.
- Build new frontends in `client/public/` and `client/admin/` using Preact and JSON APIs.
  JavaScript is required for every page except the two plain ones in `src/features/web/shell.ts`.
  `public/js/` holds only what runs before the client.
- `src/infrastructure/database/` houses the SQLite connection and append-only migrations.
- `src/features/simulation/` houses the built-in sample workspace on a second database. Keep it
  working as the main development tool while hardware is unavailable.

## Architecture, security and migrations

- Keep raw SQL in feature `repository.ts` or `repositories/*.ts` files and in
  `src/infrastructure/database/`. Only `connection.ts` imports `better-sqlite3` or constructs a
  database. Keep browser code under `public/` independent of `src/application.ts`, `src/main.ts`,
  `src/config.ts` and `src/infrastructure/`. Keep encryption calls in
  `src/features/secrets/crypto.ts` and keep Activity independent of events and the outbox.
  Run `npm run check:architecture`.
- Keep `withTransaction` synchronous and free of network I/O. After an `await`, re-check that the
  write or remote action is still current.
- Append a new migration to `src/infrastructure/database/migrations.ts` for each schema change.
  Version 1 is the whole starting schema. Never edit, reorder or squash a shipped migration,
  including version 1. Upgrade existing installations safely.
- When appending a migration, search readiness checks, diagnostics, fixtures and documentation
  for the old schema version. Update the independent expectation in
  `test/fixtures/production-container-smoke.mjs`. Use `CURRENT_SCHEMA_VERSION` for application
  tests that assert the current schema. Run `bash scripts/check-production-container.sh` before
  shipping when Docker is available.
- Send stored credentials only to the host they were entered for. Public HTML and JSON expose
  only fields explicitly selected by the public projection. Keep secrets, raw provider
  payloads, Admin-only fields and Mystery-hidden fields out of that projection.
- Make deliberate, backward-compatible changes to `/api/v1/telemetry`, `/api/v1/state`,
  `/api/public/*` and the outbound event envelope (`schema_version` 1).
- Keep the CSP in `src/infrastructure/http/security/headers.ts`. Use same-origin script and CSS
  files and preserve `script-src 'self'` and `style-src 'self'`. HTML that the server writes
  must have no inline scripts, inline event handlers, `style` attributes or `<style>` elements.
- Run `npm run check:css`. Define only selectors used by markup, give markup classes a
  stylesheet definition and keep each selector unique within its at-rule context. Put rules
  in declared cascade layers. Use palette roles and tokens for color, with literals reserved
  for tokens, generated palettes and print rules. Reserve `!important` for the existing
  `[hidden]` exception. Give authored buttons a class and pair any `button--*` modifier with
  `button`. Register dynamic class families and use `data-*` for script and test hooks.
  The complete [guardrail list](docs/architecture.md#architecture-enforcement) describes the
  enforced boundaries and exceptions.
- Get explicit approval before adding a runtime dependency, framework, bundler, database or
  background service.
- Keep Simulation's fake data current in the same PR. When a change adds or alters data
  Tapboard accepts or shows, update the seed, sensors or runner in `src/features/simulation/`
  as appropriate and describe the update in the PR. This covers telemetry, Tap, Keg, Beverage
  and recipe fields, health checks and page sections.

## Versioning & Naming

Choose the axis that owns the change. When a branch name, PR, code comment, or document refers
to a version, use the full identifier. Do not use bare `v3`, `v4` or `v5` labels.

| Layer                   | Standard and examples                                                                                   | Scope                                                 |
| ----------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| App release             | SemVer `vX.Y.Z`, such as `v3.0.0`, and descriptive branches, such as `refactor/preact-admin`            | Git tags, Docker image tags, changelog                |
| Sensory / flavor engine | `flavor-vN`, such as `flavor-v4` or the current `flavor-v5`. It advances independently of app releases. | Engine code, telemetry and prediction metadata, specs |
| Specs and ADRs          | Topic-prefixed revisions (`-rN`), such as `bjcp-judging-r4`, or sequential ADRs, such as `ADR-0009`     | `docs/specs/`, `docs/adr/` and named guides           |
| Database schema         | Monotonic integer with append-only migrations                                                           | `CURRENT_SCHEMA_VERSION` and `migrations.ts`          |

Refer to the engine as `flavor-vN`, even when an existing metadata field uses a historical
wire value. The current `flavor-v5` implementation in
[`recipe-flavor.ts`](src/shared/story/flavor/recipe-flavor.ts) exposes
`modelVersion: "recipe-flavor-5"`. Keep that value compatible in existing projections. When
adding engine-version metadata to a new contract, use the explicit `flavor-vN` identifier.
`flavor-v5-implementation` names the topic guide. A spec's draft revision stays independent
of the algorithm it describes.

## BJCP judging

- When working on BJCP judging or tasting parties, follow the
  [locked BJCP release defaults](docs/development.md#locked-bjcp-release-defaults-bjcp-judging-r4)
  and [judging release handoff](docs/development.md#bjcp-judging-release-handoff).

## Frontend migration

- Follow [ADR-0009](docs/adr/0009-vite-preact-frontend-and-json-api.md),
  [ADR-0010](docs/adr/0010-open-connectors.md) and the [roadmap](docs/v3-preact-roadmap.md).
- Keep browser-shareable math, contracts and validation in `src/shared/`. Shared imports stay
  within that directory. Client code uses `client/`, `src/shared/` and the approved Preact stack.
  Keep storage, filesystem, entropy and network I/O in server services and adapters.
- Follow Transport → Mapping → Binding for Open Connectors. Keep the existing telemetry,
  webhook, read API and outbound envelope contracts compatible during migration.
- Run the full quality gate on each migration PR. Target `refactor/preact-admin`, record Admin
  migration coverage in the parity matrix, and follow the roadmap's sync and schema ownership rules.

## Keep it simple

- Make the smallest change that fully solves the task. Reuse existing helpers first.
- No speculative abstractions, configuration options, plugin points, or "future integration"
  seams. Add generality only when a second real use exists.
- The one extension point is the connector registry in `src/features/connectors/`. It lists the
  connection kinds compiled into this repository. Tapboard never loads third-party code at runtime.
- No alias exports, duplicate method names, or "backward-compatible" synonyms for internal code.
  Rename and update the callers.
- One canonical input shape per internal API (no camelCase and snake_case variants).
- If existing code is needlessly complex, say so and propose a simplification instead of copying
  the pattern. "Too complex for its value" is a valid reason to revisit a design.
- In the PR description, justify any new table, background job, or abstraction by the concrete
  requirement it serves.

## Tests

- Test pure calculations, data transformations, HTTP behavior, telemetry and event contracts,
  and privacy guarantees. Avoid asserting incidental markup or class names.
- Never delete, skip, or weaken a test to make a change pass. Change what a test expects only when
  behavior intentionally changes, and say so in the PR.
- Remove or merge a test only when another test covers the same rule. In the PR, name the covering
  test by file and title, and show that it fails when the rule is broken in a scratch copy. This
  holds for every kind of test.
- When approved work removes a rule itself, its test goes with it. Name the rule in the PR.
- Ask the operator before removing any other test.
- Every bug fix gets a regression test that fails without the fix.
- When a form carries a record ID and revision, derive both from the same record. Submit the
  rendered form in a regression test with a newer record excluded by the selection filter, and
  cover the case where that filter leaves no eligible record.

## Documentation

- When behavior, setup, configuration, or commands change, update `README.md`,
  `docs/architecture.md`, `docs/operations.md`, `docs/development.md`, or `openapi/` in the same
  change. Docs describe the current state. Keep history in git and PR descriptions.
- The operator keeps a private design system on claude.ai ("Tapboard"). When a PR changes a token,
  a theme, or the look of a shared or public component, name what changed in the PR description
  and offer to update the design system after the merge. The code stays the source of truth.
- Every implementation PR description includes a `## MANUAL DEV TEST` section with short,
  issue-specific steps the operator runs against a rebuilt development container. Keep these
  steps in the PR description.

## Safety

- Never read or print `.env`, keys, tokens, or the Admin PIN.
- Never call live Brewfather or Home Assistant, touch the VPS, or delete Docker volumes
  (`down --volumes`) or development databases.
- Ask before dependency changes, schema migrations, feature removals, or deployment changes.

## Before asking to ship

- Iterate with `bash scripts/agent-check.sh` (and `--e2e <spec...>` for UI/route work), then run
  `bash scripts/agent-check.sh --preflight` once as a single blocking command before pushing or
  opening/updating a PR (add `--full-e2e` if broad UI changes aren't auto-escalated).
- Do not background checks to poll in a sleep loop, do not rerun passing checks unless later edits
  could invalidate them, and do not watch or poll remote GitHub Actions runs unless explicitly
  requested. Clearly distinguish passed, failed, and skipped checks in the final report.
- For changes to migrations, auth, secrets, outbound, telemetry ingest, or transactions, run
  `/code-review` and `/security-review` on the diff and address or rebut every finding.
- Use plan mode before migrations, feature removals, or changes to `src/application.ts` wiring.
- Report verification gaps when Cloud sessions lack Node 24 dependencies, a WSL launcher, or a
  Docker daemon.
- On the operator WSL workstation (when `/home/joeadmin/.local/bin/tapboard-dev` exists), follow
  the [WSL rebuild, health check, and `gh` auth workflow](docs/development.md#operator-workstation-native-wsl-launcher)
  before committing.
- Branch from the latest `origin/main`. On "ship it", commit, push, open the PR, and enable
  squash auto-merge. `main` requires the `check`, `e2e`, and `production-container` jobs and
  requires the PR to be up to date with `main`, so every commit on `main` was tested as it is.
  GitHub merges once CI passes without agent polling. A PR that falls behind waits until
  `gh pr update-branch <number>` brings it up to date and its rerun passes.
- Always turn on Auto-fix after opening a PR (standing authorization), and fix CI failures, merge
  conflicts, and valid review comments on that PR without asking. If the session can't turn it
  on, say so and ask the operator to.

## Agent coordination

Subagents are optional. Never delegate routine test execution or CI monitoring to subagents—run
`scripts/agent-check.sh` directly. Use subagents only for bounded, independent work or read-only
research and review, avoiding unnecessary heavy-model inheritance. The coordinator owns
architecture, integration, commits, branch changes, GitHub mutations, rebuilds, and final
verification, and reports the actual acceptance status. Use at most three concurrent workers with
explicit, non-overlapping ownership. Workers cannot access credentials, call live services, modify
Home Assistant, or touch production data.
