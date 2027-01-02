# Development

How to run, test, and change Tapboard locally. Project rules for changes are in [`AGENTS.md`](../AGENTS.md); the design is in [architecture](architecture.md); production operation is in [operations](operations.md).

## Run from source

Use Node 24 and install the locked dependencies. `better-sqlite3` is a native module, so npm may need a C/C++ toolchain (on Linux, GNU Make and a C++ compiler) to build it.

```sh
npm ci
npm run build:client
```

Run against a throwaway database. `TAPBOARD_EXTERNAL_ORIGIN` must match the address you open, or Admin sign-in fails:

```bash
export TAPBOARD_DATABASE_PATH=/tmp/tapboard-dev.sqlite3
export TAPBOARD_EXTERNAL_ORIGIN=http://127.0.0.1:3000
IFS= read -r -s TAPBOARD_NEW_PIN; printf '\n'
printf '%s\n' "$TAPBOARD_NEW_PIN" | npm run operator:reset-pin
unset TAPBOARD_NEW_PIN
npm start
```

Open http://127.0.0.1:3000 and sign in at http://127.0.0.1:3000/admin. `curl -fsS http://127.0.0.1:3000/healthz` returns readiness. Without `TAPBOARD_SECRET_KEY`, integration credentials can't be stored; everything else works. The [README](../README.md#configuration) lists every setting. The README's operator commands also exist as `npm run operator:reset-pin`, `operator:backup`, `operator:restore` and `operator:rotate-secret-key`.

The built-in [Simulation](operations.md#built-in-simulation) is the main way to exercise Tapboard without hardware. When a change adds or alters data Tapboard accepts or shows, update `src/features/simulation/` (seed, sensors, runner) in the same change so the sample workspace produces it.

For tasting guidance, the existing Simulation data covers an in-range match (Porter on Tap 3), an out-of-range match (Oktoberfest on Tap 1), and an unmatched beer (the barrel-aged stout on Tap 7). The style table and corpus checks run offline.

## Vite development

The [roadmap](v3-preact-roadmap.md) schedules the new Preact shells in PRs 2 and 3.
For client development, start Node with the proxy origin in one terminal and Vite in another.

```sh
NODE_ENV=development TAPBOARD_VITE_DEV=1 TAPBOARD_EXTERNAL_ORIGIN=http://127.0.0.1:5173 npm start
npm run dev:client
```

Use the same disposable database as above. Open `http://127.0.0.1:5173` for browser requests. Vite serves the client modules and proxies Tapboard routes to Node on port 3000 with the original Origin and Host. HMR uses a same-origin module and the local Vite WebSocket. The standalone development container builds the production client bundle into its image and serves it on port 3000.

The server, shared and client configs use NodeNext, ES2024-only and Bundler with DOM/Preact JSX respectively. `npm run typecheck` and oxlint cover all three. Keep network and filesystem adapters on the Node side.

## Admin console and JSON requests

Open `/admin` after signing in. Every Admin page and the signed-in phone tags run in the console. **Sandbox** opens the simulator, which also switches the active workspace.

Use `GET /api/admin/session` to obtain the current workspace and CSRF token. Admin JSON mutations send the session cookie, canonical Origin, `X-CSRF-Token`, and `X-Tapboard-Workspace`. The inline PIN unlock uses Origin and workspace validation with the same throttled authentication as the sign-in form. `POST /api/admin/session` counts as activity and extends the sign-in; the client sends it when the operator opens another page. GET requests never extend it. An expired session returns `401`, an invalid token returns `403 csrf.invalid`, and a stale workspace returns `409 workspace.mismatch`. JSON errors use `{ error: { code, message, ... } }`, with field errors, current state, a revision, or a retry delay where applicable.

Use one UUID version 4 `Idempotency-Key` per create, remove, kick, swap, cleaning, On Deck move, scale-check step, connection Test, key replacement or delivery retry. Keep the key and request body when retrying the action. The same request replays its stored response for ten minutes. A different request with the same key returns `409 idempotency.request_conflict`. The workspace database keeps up to 512 unexpired replies. A new key is never one of them: a retry of an action that made one says that it exists, without it. After a kick commits, a retry can recover the committed local result even if Brewfather completion was interrupted.

## Checks and tests

| Command                                      | What it does                                                                                                                                          |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bash scripts/agent-check.sh`                | Quiet iteration check: parallel static gates, client bundle check, and git-diff targeted unit tests (falls back to all unit tests on shared changes). |
| `bash scripts/agent-check.sh --e2e <spec>`   | Quiet UI/route iteration check: static gates, bundle check, unit tests, and specified Playwright spec(s) with `--max-failures=3`.                     |
| `bash scripts/agent-check.sh --preflight`    | Quiet pre-PR gate: static gates, bundle check, whitespace, full unit suite, and relevant E2E specs (auto-escalates on shared changes, with 1 retry).  |
| `npm run check`                              | The full gate: `npm run check:static`, then the unit tests. CI runs the same checks side by side.                                                     |
| `npm run check:static`                       | The gate without the unit tests: Prettier check, oxlint, `tsc --noEmit`, the architecture and CSS rules, and client bundle budgets.                   |
| `npm test`                                   | The `node:test` unit suite only (`test/*.test.ts`).                                                                                                   |
| `node --test test/<name>.test.ts`            | One test file.                                                                                                                                        |
| `npm run check:architecture`                 | The architecture rules only (`scripts/check-architecture.sh`).                                                                                        |
| `npm run check:bundle-size`                  | Builds the client and checks the gzip totals of both entries and their static dependencies.                                                           |
| `npm run check:css`                          | The stylesheet rules only (`scripts/check-css.ts`).                                                                                                   |
| `npm run format`                             | Rewrites files with Prettier.                                                                                                                         |
| `npm run test:e2e`                           | Builds the production client and runs Playwright against a fixture server on port 4176 (`TAPBOARD_E2E_PORT` changes it).                              |
| `npm run test:e2e -- --last-failed`          | Reruns only the browser specs that failed last time.                                                                                                  |
| `bash scripts/check-production-container.sh` | Builds the production image and checks it in a disposable Compose project; needs Docker. A local image name checks that image.                        |

`npm run check:agent` is an alias for `bash scripts/agent-check.sh`. It captures verbose logs in a temporary directory under `/tmp/tapboard-check-*`, prints a short summary on pass, and emits actionable failure excerpts directly to stdout on failure. Pass `--fix` to run `npm run format` (Prettier `--write`) before checking, and `--full-e2e` with `--preflight` to force all Playwright specs. A run of all browser specs uses three parts at the same time, each with its own server, database and output folder (`part-1` to `part-3` in `test-results/`, or in `TAPBOARD_E2E_OUTPUT_DIR`). Chosen specs run in one part.

The browser suite needs Chromium. Install Playwright's build once:

```sh
npx playwright install chromium
```

Don't let a browser test wait for real time. To wait for the next live signal, hold it with `holdLiveSignal(page)` from `test/e2e/helpers.ts` and send it from the test. For a timer in the page, use Playwright's `page.clock`.

Two runs at the same time need their own port, output folder and fixture database: `TAPBOARD_E2E_PORT`, `TAPBOARD_E2E_OUTPUT_DIR` and `TAPBOARD_E2E_DATABASE_PATH`. A run of all browser specs through `agent-check.sh` has its own databases already, and its parts use the port given, the ones 10 and 20 above it, and the port two above each.

To use an existing Chromium instead, skip the install and set `TAPBOARD_E2E_CHROMIUM_PATH` to its executable.

### Cloud environment setup (Codex Cloud and Claude Code Cloud)

`scripts/setup-cloud-env.sh` activates Node 24, persists `PATH` and `TAPBOARD_E2E_CHROMIUM_PATH` at the profile/filesystem level (and idempotently in `CLAUDE_ENV_FILE`), and runs a lockfile-stamped `npm ci --no-audit --no-fund`.

- **Codex Cloud**: In **Settings → Codex Cloud → Environments**, set the **Install script** to `bash scripts/setup-cloud-env.sh` and **re-publish** the environment so new tasks inherit the persisted Node 24 binary, dependencies, and Chromium path.
- **Claude Code Cloud**: `.claude/hooks/session-start.sh` calls `scripts/setup-cloud-env.sh` automatically on `SessionStart`. Skip `playwright install` when `TAPBOARD_E2E_CHROMIUM_PATH` is already set.

`scripts/check-production-container.sh` uses only its own uniquely named project, containers, and volume and removes only what it created; it never touches development or production data.

CI (`.github/workflows/rebuild-guardrails.yml`) runs these jobs on every pull request:

- `static`: `npm run check:static` and a changed-line whitespace check.
- `unit-part`, three times: a third of the unit tests each.
- `check`: passes only when `static` and every `unit-part` passed.
- `e2e-part`, three times: a third of the browser specs each. Failed specs are rerun once, and the first run's traces are uploaded as `e2e-first-run-<part>`.
- `e2e`: passes only when every `e2e-part` passed.
- `production-container`, and `production-container-arm64`, the same check on an ARM runner.

GitHub counts a skipped required job as passed, so `check` and `e2e` always run and look at every result themselves. `test/ci-workflow.test.ts` keeps it that way. A ruleset requires `check`, `e2e` and `production-container`, and requires the pull request to be up to date with `main`; a pull request that falls behind waits for `gh pr update-branch <number>` and a passing rerun.

Flavor tools: `node scripts/flavor-resolve.ts <fermentables|hops|yeasts|miscs> "<name>" [--maker M] [--code C] [--type T] [--form F] [--color SRM]` shows how one ingredient resolves, and `node scripts/report-flavor-corpus.ts [output-path]` regenerates the offline corpus report (default `docs/reports/flavor-corpus.json`). The file remains the flavor-v4 report, using the archived engine in `test/fixtures/flavor`. Run the tasting web tests for restart, duplicate submissions and full form limits. Use a disposable database for migration checks. Standard output also compares flavor-v5, with counts in stop order 0–4 then null and each changed word list by fixture ID. [The catalog sources](flavor-catalog-sources.md#adding-or-updating-an-ingredient) explain how to add an ingredient.

## Public frontend

Run `npm run build:client` before starting Node from a checkout. Every page requires JavaScript, except the plain not-found page. For hot reload, run the Vite proxy as described in [ADR-0009](adr/0009-vite-preact-frontend-and-json-api.md#7-local-dev-proxy-distroless-docker-accessibility-testing-and-bundle-budgets).

The public Story API returns `likes` as a count and retains the deprecated `sensory` compatibility field through `v3.0.0`. Use Admin Tap History or the Keg Room fill page to see pour history.

## Development container

### Operator workstation: native WSL launcher

This applies only where `/home/joeadmin/.local/bin/tapboard-dev` exists. The launcher lives outside the repository and is not on the PATH, so use its full path. It runs a native WSL container (through `/mnt/c/Program Files/WSL/wslc.exe`) named `tapboard-dev` at http://localhost:3000; Docker Desktop is not needed.

```sh
/home/joeadmin/.local/bin/tapboard-dev start     # start the existing container and wait until healthy
/home/joeadmin/.local/bin/tapboard-dev health    # check /healthz reports the repository's current schema
/home/joeadmin/.local/bin/tapboard-dev rebuild   # rebuild from the working tree and recreate the container
/home/joeadmin/.local/bin/tapboard-dev status    # container state, image revision, mounts, and ports
/home/joeadmin/.local/bin/tapboard-dev logs      # the last 100 log lines
/home/joeadmin/.local/bin/tapboard-dev stop
/home/joeadmin/.local/bin/tapboard-dev pin       # set the PIN from an interactive terminal
/home/joeadmin/.local/bin/tapboard-dev --help
```

`rebuild` builds `Dockerfile.dev` from the `/home/joeadmin/projects/tapboard` checkout, including uncommitted changes, labels the image with the revision and whether the tree was dirty, and waits for health. It needs a regular, Git-ignored `.env` in that checkout, which it passes to the container without reading. Start, stop, and rebuild keep the `tapboard-dev-data` volume and its PIN. That volume is separate from portable Compose's `tapboard-dev_tapboard-data`; never swap or delete either. The container does not start automatically after a Windows reboot. This workflow does not replace the Docker-based production container check.

#### WSL agent ship workflow

- Once the change is ready and preflight passes, run `tapboard-dev rebuild` and then `tapboard-dev health` from `/home/joeadmin/.local/bin/tapboard-dev` before any commit (standing authorization). The recreated container must run the current working tree, including uncommitted changes, and report healthy at http://localhost:3000/healthz. Preserve the `tapboard-dev-data` volume and the PIN.
- A rebuild or health failure blocks shipping. Report the exact error. On success, present http://localhost:3000 and the `MANUAL DEV TEST`, then wait for "ship it" before committing. A passing health check is not "ship it". If runtime code changes afterwards, rebuild again.
- After merge, update local `main`, rebuild without deleting the development volume, verify `/healthz`, and exercise the issue-specific manual checks.

#### GitHub CLI authentication in WSL

Treat `gh auth status` as diagnostic in WSL. It can report stale authentication while the CLI and Git are still usable. Identify the CLI with `type -a gh` and `gh --version`. Check real, read-only authentication with `gh api user --jq .login` and repository access with `gh repo view --json nameWithOwner,defaultBranchRef` or the exact read-only PR operation. Check any alternate installed CLI context and distinguish authentication from sandbox, DNS, proxy, network and service failures. Use the required sandbox approval flow for a legitimate retry. Report expired or invalid credentials only when the authenticated and repository checks both fail for an authentication-specific reason. List the commands and sanitized error category. Never print tokens, credential files or configuration contents.

### Portable Docker Compose

This needs Docker Engine with the Compose v2 plugin and an ignored `.env` holding a canonical 32-byte base64url `TAPBOARD_SECRET_KEY`. No real key belongs in Git. Write a new key without printing it (the command does nothing if `.env` exists):

```sh
test ! -e .env && (umask 077; printf 'TAPBOARD_SECRET_KEY=' > .env; openssl rand -base64 32 | tr '+/' '-_' | tr -d '\n=' >> .env; printf '\n' >> .env)
```

The README lists the [other settings](../README.md#configuration). Build, start, and control the service:

```sh
docker compose -f compose.dev.yaml up --build -d
docker compose -f compose.dev.yaml ps
curl -fsS http://127.0.0.1:3000/healthz
docker compose -f compose.dev.yaml logs -f --tail=200 tapboard
docker compose -f compose.dev.yaml restart tapboard
docker compose -f compose.dev.yaml stop
docker compose -f compose.dev.yaml down
docker compose -f compose.dev.yaml up --build --force-recreate -d
```

The app is published at http://127.0.0.1:3000, which is also its configured origin. SQLite lives at `/app/data/tapboard-v2.sqlite3` on the `tapboard-dev_tapboard-data` volume, which stop, `down`, restart, recreate, and rebuild all keep. Set the PIN over stdin while the service runs:

```bash
IFS= read -r -s TAPBOARD_NEW_PIN; printf '\n'
printf '%s\n' "$TAPBOARD_NEW_PIN" | docker compose -f compose.dev.yaml exec -T tapboard npm run operator:reset-pin
unset TAPBOARD_NEW_PIN
```

Key rotation and backups work as in [operations](operations.md#protect-the-pin-and-encryption-key), with `docker compose -f compose.dev.yaml` in place of the production Compose prefix. Keep the production Compose example for its separately named production project; don't point the development project at it.

### DEV-ONLY destructive reset

This deletes the portable development database volume. Never run it for another Compose project, and never as a normal rebuild:

```sh
docker compose -f compose.dev.yaml down --volumes
docker compose -f compose.dev.yaml up --build -d
```

`compose.dev.yaml` declares only the Tapboard development data volume, so this does not touch other projects. The fresh database has no PIN until you set one.

## Pull requests

Every implementation pull request description includes a `## MANUAL DEV TEST` section: short steps, specific to that change, that the operator runs against a rebuilt development container. These steps belong only in the pull request, never in README or the guides; the guides describe the current state.

## Releases

The version is in `package.json`. [Operations](operations.md#production-image) says what a major, minor and patch version promise; a migration needs at least a minor one. A pre-release looks like `1.3.0-beta.1` (`alpha`, `beta` or `rc`) and gets only its exact tag. Once it is out, no lower version can be released, so a fix for the version before it has to be built by hand.

1. In a pull request, run `npm version <version> --no-git-tag-version` and set the same version in `compose.production.example.yaml`. Merge it. Until the release is out, the example on `main` names an image that doesn't exist yet.
2. Run `node scripts/release-notes.ts` to see what the release would say (`git fetch --tags` first).
3. On GitHub, open **Actions → Release → Run workflow** on `main`. It stops before building unless the commit is the unchanged result of a merged pull request whose required checks passed, and the version is higher than every published one.
4. It builds each platform on its own kind of runner, runs the production container check on it, and scans it. A high or critical vulnerability that already has a fix stops the release; the log lists the others.
5. Read the results and the notes in the run's summary, then choose **Review deployments → release → Approve**. The tested images are published, then the tag and the release. Rejecting leaves nothing behind.

The notes come from the titles of the commits on `main` since the last release, which are the pull request titles:

| Title starts with                     | Goes under                                          |
| ------------------------------------- | --------------------------------------------------- |
| `feat!:`, `fix!:` or another `!`      | Before you update: the operator has to do something |
| `feat:`                               | New                                                 |
| `fix:`                                | Fixed                                               |
| `perf:`                               | Faster                                              |
| `security:` or `fix(security):`       | Security                                            |
| Anything else, and dependency updates | Under the hood, folded shut                         |

So a title says what changes for the person who runs Tapboard, and a scope names the area: `feat(kegs): weigh kegs and check scales`. The notes of a release can still be edited on GitHub; its tag and file can't.

A published version never changes. If the last steps fail, choose **Re-run failed jobs**: that publishes the same images. A completely new run builds other images, so it refuses a version whose image is already out; raise the version instead.

The workflow uses only GitHub's own token, and only the approved job may write packages. It needs the `release` environment with a required reviewer and `main` as its only branch, and refuses to start without them. Release immutability is on in the repository's settings.

Dependabot proposes updates every week: one pull request each for npm packages, actions and base images, and major versions alone. `.github/workflows/dependabot-merge.yml` lets npm and base image updates merge by themselves once the required checks pass. Major versions and updates of actions wait for a person. A pull request that falls behind `main` waits until Dependabot rebases it, or for `gh pr update-branch <number>`. A new base image reaches servers only with the next release. The three pinned tools in `scripts/release-image.sh` are updated by hand.

## BJCP judging release handoff

### Locked BJCP release defaults (`bjcp-judging-r4`)

1. **Independent publication.** A party is started either as a casual tasting or as BJCP judging, never both. A party from before December 2026 can have both sections, and these rules still apply to it: Casual and BJCP close and publish separately. Casual uses **Approve tasting**. Approving an individual BJCP sheet stages it. **Publish results** atomically freezes a numbered snapshot. Late approvals require explicit republication. One or two approved sheets can publish a limited result with personal sheets only. Group statistics and a public Story score require three approved sheets. **Publish score to Story** is a separate host action. In a blind party, published results use the entry number until every section it has stops accepting submissions. Story publication waits for the same closure. Mystery restrictions and host score guards still apply. Submitted blind sheets are read-only unless the host reopens them. Non-blind sheets remain editable until scoring closes. Every committed save appends an immutable revision.
2. **Exclusion and restoration.** Soft-exclude with `excluded_at` and retain the original sheet and revisions. Before BJCP publication, one tap on **Restore** clears `excluded_at` and returns the sheet to `pending_review` without a publication preview or a session version increment. After publication, **Exclude** and **Restore** require a preview and increment the session version. Restoring a sheet can automatically reinstate a Story score that moderation hid, when the preview confirms that the score qualifies.
3. **Two-judge consent (post-cutover).** Scope consent to a single beer and active round. Start each round with fresh consent. Consent locks that judge's initial score while it remains in effect. Withdrawal before the peer consents resets consent. Once both judges consent, consent stays active through reconciliation. Preserve the original individual scores alongside any consensus score.
4. **Release scope.** Ship `beer-2021`, `mead-2026` and `cider-2025-v2` (including perry), mobile evaluation (with a tab for each section of a party that has both), lazy participant allocation up to 100, fragment recovery, score-visibility guards, versioned moderation and a static post-reveal warning for a spread greater than seven points. Gate live discussion until `v3.1.0`. Keep the domain code, tests and additive schema.

### Deferred live discussion checklist

Live discussion is deferred to the post-Preact `v3.1.0` release. The domain implementation,
normalized discussion tables and draft workflow tests remain available. Before enabling
the release gate in `src/features/judging/lifecycle.ts`, complete these items.

- [ ] Build the guest's and Admin's discussion controls in Preact. Commit `6e9ea9b` still has
      the guest's old ones, in `public/js/judging-party.js` and
      `views/partials/judging-discussion.eta`. Use protected routes and visibility-aware polling. Keep the static warning usable on its own.
- [ ] Scope two-judge consent to a single beverage and active round. Remove carry-over.
      Lock the initial score while consent is active and allow pre-peer withdrawal to reset
      consent. Preserve original individual scores during reconciliation and alongside consensus.
- [ ] Exercise anonymous comparisons, two-person consent, concurrent responses, panel
      transitions, recovery and draft preservation under the re-enabled routes.
- [ ] Restore a live discussion Simulation scenario and update the operator documentation.
- [ ] Verify release routes, privacy and mobile behavior in Chromium. Exercise Safari
      and Android Chrome on physical devices when available and record the coverage.

The current release uses separate numbered BJCP snapshots and explicit Story publication.
Casual decisions publish through their own action. For blind parties, enforce the identity
hold across both sections until all submissions close, and keep Mystery restrictions in
effect at every projection.
