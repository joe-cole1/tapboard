# Tapboard operator and security guide

This guide covers running Tapboard in production with Docker Compose: deployment, reverse proxies, the PIN and encryption key, backups, Simulation, System administration, and diagnosing failures. `GET /healthz` reports the database schema version the running build expects (see [architecture](architecture.md#sqlite-and-migrations)). Development and test commands are in [development](development.md).

## Production image

Every release publishes one image for amd64 and arm64 at `ghcr.io/joe-cole1/tapboard`:

| Tag      | Moves to                                                         |
| -------- | ---------------------------------------------------------------- |
| `1.2.3`  | Never. A published version stays as it is                        |
| `1.2`    | The newest fix of 1.2                                            |
| `1`      | The newest version that starts with 1                            |
| `latest` | The newest version. A pre-release has no part in the moving tags |

What a new version number means for you:

- **Major** (2.0.0): you have to do something by hand, or a public interface breaks. The release says what.
- **Minor** (1.3.0): new features, or a change to the database. Going back needs a backup.
- **Patch** (1.2.4): fixes only. Going back is always safe.

The image is [distroless](https://github.com/GoogleContainerTools/distroless): Node 24 and Tapboard, without a shell, npm or a package manager. Every command starts with `node`, such as `node src/operator/backup.ts`. It runs as UID/GID 1000, listens on `0.0.0.0:3005`, and stores SQLite at `/app/data/tapboard-v2.sqlite3`. Root owns the application files, so only `/app/data` is writable. It supports a read-only root, a `/tmp` tmpfs, dropped capabilities, `no-new-privileges`, `init`, and a 15-second stop grace. `GET` and `HEAD /healthz` share readiness semantics.

**In your own Compose file**, use the `image`, `user`, `read_only` and the other protection lines of `compose.production.example.yaml`. The image brings its own health check, so leave `healthcheck` out. A check that calls `wget`, `curl` or a shell can't work.

### Check an image

This proves that the image was built from this repository's `main` by its release workflow. It needs the [GitHub CLI](https://cli.github.com/), signed in:

```sh
gh attestation verify oci://ghcr.io/joe-cole1/tapboard:1.1.0 --repo joe-cole1/tapboard --signer-workflow joe-cole1/tapboard/.github/workflows/release.yml --source-ref refs/heads/main
```

The image also holds a list of everything in it:

```sh
docker buildx imagetools inspect ghcr.io/joe-cole1/tapboard:1.1.0 --format '{{ json (index .SBOM "linux/amd64") }}'
```

### Build it yourself

`compose.build.yaml` builds a checkout instead of using a published image. Add it after the example on every command:

```sh
docker compose -p tapboard-prod -f compose.production.example.yaml -f compose.build.yaml up -d --build
```

`Dockerfile.dockerignore` admits only the runtime build inputs and excludes environment files, keys, databases, logs, and host dependencies. Git credentials belong to the deployment tool, never to build arguments or committed URLs.

### Older setting names

Existing external env files may use these aliases:

| Canonical setting          | Accepted fallback                      |
| -------------------------- | -------------------------------------- |
| `TAPBOARD_PORT`            | `PORT`                                 |
| `TAPBOARD_DATABASE_PATH`   | `DATA_DIR` plus `/tapboard-v2.sqlite3` |
| `TAPBOARD_EXTERNAL_ORIGIN` | `TAPBOARD_PUBLIC_ORIGIN`               |

Canonical settings always win and keep their validation, even when invalid or empty. An empty legacy origin is treated as unset. The image sets `PORT=3005`, `DATA_DIR=/app/data`, and `TAPBOARD_HOST=0.0.0.0`. Local operator commands use the same configuration resolution as the server. Removing an alias is a breaking change.

## Deploy with Compose

Use Docker Compose 2.24.0 or later. In an empty folder named `tapboard`, download the example of the newest release as `compose.yaml`. Run every command in this guide in that folder:

```sh
curl -fL -o compose.yaml https://github.com/joe-cole1/tapboard/releases/latest/download/compose.production.example.yaml
```

Put the encryption key and your settings in a file named `.env` next to it. Only its owner may read it (mode 0600):

```sh
(umask 077 && set -C && printf 'TAPBOARD_SECRET_KEY=%s\n' "$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '\n=')" > .env)
```

It refuses to replace an existing `.env`, because a new key can't read what the old one encrypted. Then start Tapboard and [set the PIN](#initialize-and-update):

```sh
docker compose up -d
docker compose ps
curl -fsS http://127.0.0.1:3005/healthz
```

The file names its Compose project `tapboard` (the first release leaves that to the folder's name). Keep that name: another one starts with a new, empty data volume. If you started Tapboard with another name, such as `-p tapboard-prod`, keep using it on every command. The example publishes `127.0.0.1:3005` by default, and enforces UID/GID 1000, a read-only root, a restricted 16 MiB `/tmp`, dropped capabilities, no-new-privileges, init, at most 1 GiB of memory and 128 processes and threads, SIGTERM with a 15-second grace, and one writable named data volume. Docker restarts Tapboard if it goes over the memory limit; the most measured was 400 MiB, with Simulation on and many pages loading at once. Only `/app/data` persists. A fresh named volume takes the image's directory ownership; an existing bind mount must already let UID/GID 1000 write. Do not run Tapboard as root to work around permissions.

`.env` holds your settings; [`.env.example`](../.env.example) shows the required, recommended and optional ones. Without `TAPBOARD_SECRET_KEY`, Compose stops and says so. The file never enters an image or Git. Besides its owner and root, anyone who may use Docker on this computer can read the key, because Docker shows a container's settings.

To keep it elsewhere, export its absolute path in two variables before every Compose command. `TAPBOARD_ENV_FILE` supplies the container's runtime variables; `COMPOSE_ENV_FILES` supplies the key, image, published address and port, and external origin. With only the first, Compose stops because it can't find the key. Shell variables take precedence over the file. Never commit a real key or put it in a build argument, and avoid printing the interpolated Compose configuration, which can contain secrets. The container's host, port, and database path are fixed by the Compose file.

```sh
export TAPBOARD_ENV_FILE=/absolute/path/to/tapboard.env COMPOSE_ENV_FILES=/absolute/path/to/tapboard.env
docker compose up -d
```

Set one exact browser-visible origin in `TAPBOARD_EXTERNAL_ORIGIN`. Admin sign-in and every Admin change are accepted only from that origin, so open Tapboard at exactly that address. For direct LAN HTTP, publish on the host's LAN address and set its exact origin, including the port; the container still listens on 3005:

```dotenv
TAPBOARD_PUBLISH_ADDRESS=192.168.1.50
TAPBOARD_PUBLISH_PORT=3005
TAPBOARD_EXTERNAL_ORIGIN=http://192.168.1.50:3005
```

## Reverse proxy

For a same-host HTTPS proxy, keep loopback publishing and set the HTTPS origin, for example `TAPBOARD_EXTERNAL_ORIGIN=https://tapboard.example.com`. An `https` origin makes session cookies Secure. Set `TAPBOARD_TRUSTED_PROXIES` to the exact source address the proxy connects from; wildcards and CIDR ranges are not accepted, and forwarded headers never replace the configured origin. Serve Tapboard at the root of its origin, preserve the Host header, and pass SSE through without buffering: `/api/public/events` and `/api/admin/events` are long-lived connections.

The proxy must also send `X-Forwarded-For` with the visitor's address, because Tapboard counts wrong PINs for each address. In nginx:

```nginx
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
```

Tapboard reads the header only from a connection that comes from an address in `TAPBOARD_TRUSTED_PROXIES`. To check it, open **Admin → System**: under the PIN it says at which address Tapboard sees your browser. If that is the proxy's address, add exactly that address to the setting, or make the proxy send the header. Until then everyone behind the proxy counts as one address.

A recipe file can be 5 MiB, and three times that while it is sent. nginx accepts 1 MiB unless told otherwise:

```nginx
client_max_body_size 16m;
```

Tapboard's routes fall into two groups:

| Restrict at the proxy (Admin)                  | Keep reachable (public and devices)                                                                                       |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `/admin` and `/admin/*`: Admin pages and login | `/` and `/taps/*`: dashboard and Brew Story pages                                                                         |
| `/api/admin/*`: Admin JSON and Admin events    | `/api/public/*`: dashboard data, Story JSON, live events, Tap Wars and its vote form, the rating form; and `/api/on-deck` |
|                                                | `/party` and `/party/*`: tasting-party guest pages and answer forms                                                       |
|                                                | `/assets/*`: stylesheets, scripts, fonts, and images                                                                      |
|                                                | `/healthz`: readiness                                                                                                     |
|                                                | `/api/v1/telemetry/*`: device telemetry, authenticated by each source's Bearer key                                        |
|                                                | `/api/v1/webhooks/*`: devices' own JSON, authenticated by each JSON webhook's key                                         |

A JSON webhook set up with its key **in the address** puts that key in every request line, and most proxies log those. Tapboard itself logs no addresses. Prefer the key in a header; otherwise turn off access logging for `/api/v1/webhooks/`, for example with `access_log off;` in an nginx `location`, or replace the key if a log was shared.

Tasting-party links carry an unguessable code in the URL. Keep `/party/*` public and disable access logging for that path, for example with `access_log off;` inside the nginx `location /party/` block. The party page uses the same-origin referrer policy. Also suppress or redact same-origin referrer fields containing `/party/` in access logs for assets or other public routes. Keep the configured external origin and the public asset routes reachable for guests using the link or QR code.

Admin already requires the PIN, a session, CSRF, and the exact origin, but the four-digit PIN is a small secret. To protect it further, limit `/admin*` and `/api/admin*` at the proxy, for example to LAN or VPN client addresses or behind proxy authentication. Do not move Admin to another host name: Admin works only from `TAPBOARD_EXTERNAL_ORIGIN`. The dashboard's Settings link points at `/admin`, so visitors outside the allowed range see the proxy's refusal. Every other path returns 404.

For an existing containerized proxy, attach Tapboard to a private network and remove its host port in an operator-owned override. Docker's [merge reference](https://docs.docker.com/reference/compose-file/merge/) documents `!reset`. This fragment assumes an already-created external network; adapt its name and connect the proxy to it:

```yaml
services:
  tapboard:
    ports: !reset []
    networks: [proxy]
networks:
  proxy:
    external: true
    name: tapboard-proxy
```

Pass both files in order: `docker compose -f compose.yaml -f <operator-proxy-override> up -d`. The proxy forwards to `tapboard:3005`, and only the proxy publishes browser-facing ports. `TAPBOARD_TRUSTED_PROXIES` is still the proxy's exact observed address. Optional integrations need outbound network access, so do not make Tapboard's only network internal without another egress path.

## Initialize and update

A clean volume starts an empty database with no PIN. Set the PIN over stdin with hidden input; it is never a command argument:

```bash
IFS= read -r -s TAPBOARD_NEW_PIN; printf '\n'
printf '%s\n' "$TAPBOARD_NEW_PIN" | docker compose exec -T tapboard node src/operator/reset-pin.ts
unset TAPBOARD_NEW_PIN
```

The same command recovers a forgotten PIN; it also revokes every session and clears all wrong PINs. Changing the PIN in **Admin → System** requires the current PIN and also revokes every session.

### Update

Read the release notes, [take a backup](#back-up-and-restore) and copy it off the server. Then change the version in the `image:` line and start again. The project and its data volume stay:

```sh
docker compose pull
docker compose up -d
docker compose ps
curl -fsS http://127.0.0.1:3005/healthz
```

A new version can also change the rest of the example, so compare your file with the new one.

### Go back

After a patch version, set the old version in the `image:` line and run the same commands. After a minor or major version the database may have changed, and the older version refuses to start with it; nothing is lost. Set the old version, then [restore](#back-up-and-restore) the backup from before the update. What Tapboard recorded since then is gone.

### What to expect

Use the LAN or proxy URL instead when selected. Readiness reports only local application and database status; an integration outage can degrade the connectivity status in Admin while readiness and Admin stay available. Databases upgrade automatically on startup; an older image refuses a newer database. Keep the data volume on a local disk: write-ahead logging is not safe on a network share. A database this version doesn't support is refused and left as it is, and Tapboard doesn't start. That includes every database from before the starting schema, when schema versions had reached 45, and the Simulation database beside it: Tapboard can't upgrade those. Never use `down --volumes` as an update step.

## Protect the PIN and encryption key

Sign-in is blocked for a while after too many wrong PINs:

| Who is trying                                  | Wrong PINs allowed                                                        |
| ---------------------------------------------- | ------------------------------------------------------------------------- |
| A browser that has signed in before            | 5 in 15 minutes and 20 in 24 hours, counted for that browser alone        |
| Any other browser                              | 5 in 15 minutes and 20 in 24 hours, for its address (an IPv6 /64 network) |
| All browsers that have not signed in, together | 50 in 24 hours                                                            |

Nobody else's wrong PINs can block a browser that has signed in before. Tapboard recognizes it by a cookie that lasts a year from its last sign-in and signs nobody in; it remembers the newest 50. Clearing cookies makes a browser a stranger again. So does changing the PIN, except for the browser that changed it. If all you have is a new browser while someone is guessing, the reset command [above](#initialize-and-update) clears every count. Wrong PINs and their addresses are deleted after 24 hours and never shown, but a database backup holds those of its last day.

The four-digit PIN uses scrypt; it has limited offline resistance if its verifier is stolen. The encryption root key, `TAPBOARD_SECRET_KEY`, is independent of the PIN: it is a canonical 32-byte base64url value (43 characters) that encrypts integration credentials such as Brewfather API keys and outbound tokens. A missing or wrong key disables those credentials and leaves everything else working; encrypted rows are kept. Restore the correct key rather than deleting rows. Never put the key in command arguments, logs, screenshots, issues, or browser input.

To rotate the key, pipe the old and new keys over stdin. The command verifies the old key and re-encrypts every credential in one transaction:

```bash
IFS= read -r -s TAPBOARD_OLD_KEY; printf '\n'
IFS= read -r -s TAPBOARD_NEW_KEY; printf '\n'
printf '%s\n%s\n' "$TAPBOARD_OLD_KEY" "$TAPBOARD_NEW_KEY" | docker compose exec -T tapboard node src/operator/rotate-secret-key.ts
```

After it succeeds, replace only `TAPBOARD_SECRET_KEY` in the environment file (`TAPBOARD_ENV_FILE`, default `.env`), recreate the service, and clear the variables. You can do that in an editor. Or let this do it, which needs Node on the host:

```sh
export TAPBOARD_NEW_KEY
node --input-type=module <<'NODE' && docker compose up -d --force-recreate
import { readFileSync, writeFileSync, renameSync, lstatSync } from "node:fs";
const path = process.env.TAPBOARD_ENV_FILE ?? ".env";
if (!lstatSync(path).isFile() || lstatSync(path).isSymbolicLink()) throw new Error("Expected a regular env file");
const key = process.env.TAPBOARD_NEW_KEY;
if (!key || !/^[A-Za-z0-9_-]{43}$/.test(key) || Buffer.from(key, "base64url").toString("base64url") !== key) throw new Error("Invalid new key");
const old = readFileSync(path, "utf8");
const lines = old.split(/\r?\n/).filter(line => !/^\s*(?:export\s+)?TAPBOARD_SECRET_KEY\s*=/.test(line));
const temporary = `${path}.rotation.tmp`;
writeFileSync(temporary, `${lines.join("\n").replace(/\n*$/, "")}\nTAPBOARD_SECRET_KEY=${key}\n`, { mode: 0o600, flag: "wx" });
renameSync(temporary, path);
NODE
unset TAPBOARD_OLD_KEY TAPBOARD_NEW_KEY
```

## Back up and restore

`node src/operator/backup.ts [--keep count] [target-directory]` takes an online snapshot while Tapboard keeps running. The database uses SQLite's write-ahead log: the newest changes live in `tapboard-v2.sqlite3-wal` until SQLite folds them into the main file, so copying the main file alone can miss them. The command instead runs SQLite's `VACUUM INTO` on a read-only connection: it copies one committed state, including the log, into one complete file, and never migrates or modifies the source. Tapboard keeps recording while the snapshot reads. Each copy must pass SQLite's `quick_check` and foreign-key check before it gets its final name; otherwise the command exits nonzero. The saved Simulation database is copied too when it exists. The default target is `<database directory>/backups`, which in the production container is `/app/data/backups` on the persistent volume, because the root filesystem is read-only. An existing `/app/backups` mount can be the target when it's writable by UID 1000 and its filesystem supports hard links, which publish each finished copy without replacing anything. The command reads no stdin and never reads `TAPBOARD_SECRET_KEY`.

```sh
docker compose exec -T tapboard node src/operator/backup.ts
```

The command prints only each copy's path and size, such as `/app/data/backups/tapboard-v2-20261017T031500Z.sqlite3 (1048576 bytes)`; a Simulation copy has the same name plus `.simulation.sqlite3`. Names carry a UTC timestamp, and an existing file is never overwritten. If any copy fails, the command exits 1 and removes that copy, so every file under a backup name passed the check; a killed run can leave `*.partial` and `*.partial-journal` files to delete. A failure prints one stderr line with a fixed reason, such as `Operator command failed: the database stayed locked for 5 seconds.`, `… a backup with this name already exists.`, or `… the copy of the Simulation database failed its integrity check.`, so cron mail tells lock contention, a full disk, and corruption apart. Reasons never include error text, paths, or secrets; an unexpected error prints only `Operator command failed.` The copies contain the Admin PIN verifier and encrypted integration credentials, so each is created with mode 0600. A missing target directory is created with mode 0700; its parent must already exist.

Copy a backup out of the container, then move it off the host with your own tooling. `docker compose cp` keeps the 0600 mode:

```sh
docker compose cp tapboard:/app/data/backups/tapboard-v2-20261017T031500Z.sqlite3 /secure/tapboard-backups/
```

Tapboard has no backup scheduler; use the server's own cron. This script, run from a crontab entry such as `15 3 * * * /usr/local/bin/tapboard-backup`, takes a backup. `--keep 7` then deletes all but the newest seven and their Simulation copies. It deletes nothing when the new backup fails, and never touches a file with another name. Copy new backups off the host in the same script if you rely on them for disaster recovery.

```sh
#!/bin/sh
set -eu
cd /path/to/tapboard
# With a file outside this folder, export TAPBOARD_ENV_FILE and COMPOSE_ENV_FILES here: cron has no shell variables.
docker compose exec -T tapboard node src/operator/backup.ts --keep 7
```

Backups never contain `TAPBOARD_SECRET_KEY`. Store the key separately from them, for example in a password manager: anyone holding both a backup and its key can decrypt the stored credentials, and a restored database without the matching key keeps its encrypted credentials but cannot use them until that key is configured. Root-key rotation re-encrypts only the live database, so keep each key for as long as you keep backups made under it.

To restore, stop Tapboard, run the restore command, and start it again. Take a backup first if the current database might still be needed: restoring replaces it.

```sh
docker compose stop tapboard
docker compose run --rm -T tapboard node src/operator/restore.ts < /secure/tapboard-backups/tapboard-v2-20261017T031500Z.sqlite3
docker compose up -d
curl -fsS http://127.0.0.1:3005/healthz
```

Use `up -d` and not `start`, which would bring back the version that ran before. The command prints `Database restored.` It receives the whole backup first, and replaces the database only when the backup is complete and this version of Tapboard can use it. Otherwise it changes nothing and says why, such as `Operator command failed: the backup is damaged or incomplete.` It also refuses while Tapboard is running. It removes the `-wal`, `-shm`, and `-journal` files of the replaced database, because SQLite would apply that old log to the restored one. Never delete those files yourself: after a crash or power cut they hold committed changes, and the next start applies them.

Restore a Simulation copy the same way, with `node src/operator/restore.ts --simulation`. A backup from an earlier schema is upgraded; an older image refuses a backup with a newer schema, and this version refuses one from before the starting schema. A restore also brings back the PIN and Admin sessions from backup time: if the PIN changed or sessions were revoked since, [set the PIN](#initialize-and-update) afterwards, which sets the PIN and revokes every session. Never use `down --volumes` as part of a restore. Browser restore and key escrow are outside Tapboard.

## Set up the displays

**Admin → Display Studio** has two pages. **Default theme** is for every screen: the Tapboard name, theme, font, accent color, what to do with more than six Taps, what the Tap cards show, the order of the Taps and the bottom line. Each change saves by itself. **This display** gives the browser you are using its own theme, font, accent, units, serving temperature and layout. Those choices stay in that browser and aren't in a backup. **Reset to default theme** removes them. A browser that refuses storage says so and keeps following the default theme. Live and Simulation keep separate choices.

Both pages show your Taps as guests see them now, at the size of a phone, a tablet or a TV. A Mystery Tap stays hidden there too. While no Tap is on display, the preview shows a sample card.

**Tap order** changes only the dashboard. **Move up** and **Move down** move a Tap one place, on every screen at once. A hidden Tap keeps its place for when it returns, and a new Tap goes last. **Use number order** starts over. Admin, phone tags and device addresses keep going by Tap number. If another device changed the order first, your move is refused and the page shows the new order.

## Show what is brewing

One line under the Tap cards shows what comes next: **On Deck**, **Conditioning**, **Cold crashing** and **Fermenting**, in that order. Choose the groups under **Admin → Display Studio → Default theme → Bottom line**; only On Deck is on at first. A group without a beer isn't shown, and when nothing is left the line disappears and the Tap cards use its space.

**Which batches.** Only beverages in Tapboard. Under **Admin → Beverages**, tick the Brewfather batches to add; **Mystery** there keeps a batch's name from guests from the first moment. The list has the statuses chosen under **Admin → Connections → Brewfather**: Fermenting, Conditioning and Completed at first.

**Stage and days.** Brewfather's status decides. A Fermenting batch shows as Cold crashing from the first fermentation step with "crash" in its name, or else from the first step at 45 °F (7 °C) or below that follows a warmer one. Fermenting counts down to the cold crash, or to the last step; Cold crashing counts down to the last step, and past that day it says "any day now". Conditioning, and a batch without steps, shows the days so far. Days are calendar days in your time zone. A beer that ferments this cold after a warmer start shows as Cold crashing too early.

**Without Brewfather**, choose a stage and the date it began on the beverage's **Info** tab.

**Leaving the line.** A batch leaves when one of its kegs goes On Deck or on a Tap, or has ended. For a stage chosen by hand, only kegs filled on or after its date count, so you can brew the same beer again while the last keg is pouring. While Brewfather can't be reached, the last known stage stays and its days go on. A batch deleted on Brewfather leaves the line; its beverage stays.

**Keep off the bottom line** and **Mystery** are on the beverage's **Info** tab. A mystery shows as "Mystery beer" with its days, and each keg filled from it starts as a mystery. A change affects only kegs filled afterwards. **Admin → Beverages** lists every batch that is brewing, with its real name and the reason when guests don't see it, and the completed batches that never were in a keg.

## Add beverages from a recipe file

**Admin → Beverages → Add from a file** reads a file with one or more recipes and shows them as a list. Tick the ones to add; each becomes a Custom beverage with its name, type, style, numbers and cleaned recipe. A Brewfather batch brings its measured values. A recipe that Tapboard already has says **Already added as …** and starts unticked, and one that can't be read says why without stopping the others. The list waits 15 minutes, for the browser session that sent the file, and is gone after a restart. The formats and limits are the ones below, with up to 500 recipes in a file.

## Import a recipe file

On a Custom beverage with no editable custom recipe, **Admin → Beverages → (beverage) → Import recipe file** accepts one recipe as file text. With JavaScript, **Recipe file** picks a file from disk; without it, paste the file's contents into the text box. Supported formats:

- Brewfather batch or recipe export (JSON). For an export of several, use **Add from a file**.
- BeerJSON (versions 1 to 3).
- BeerXML 1.0. In BeerSmith use **File → Export → BeerXML**; its native `.bsmx` files are not supported.

Files are limited to 5 MiB and, here, to one recipe. JSON must be strict, and XML must be well-formed with no DOCTYPE or custom entities. Tapboard keeps only the cleaned recipe (at most 256 KiB): ingredients, targets, mash and fermentation steps, and style. Notes, tasting notes and brewer names are dropped. The import is permanent and read-only; importing the identical file again changes nothing, and a different recipe needs a new Custom beverage. BeerXML and BeerJSON values are recipe targets, never batch measurements. The import works the same in Simulation, where it changes only the sample workspace.

## Built-in Simulation

Simulation is a saved sample taproom for trying Tapboard without hardware. Open **Admin → Sandbox** and turn on **Enable simulation**, the page's one on/off switch; Tapboard creates the sample workspace and shows its simulated sensors on the same page. The dashboard, Beverages, Kegs, Fills, Taps, display controls, and history then show the sample workspace under a **Simulation** banner. The switch is installation-wide, so other open displays follow it.

A new sample workspace has four beers and a cider on tap (Oktoberfest, Saison, Porter, Sample Orchard Cider, and Bourbon Barrel Stout) and two On Deck (Hefeweizen, and a Spiced Lager that is a mystery before it is assigned, so guests see "Mystery beer"). **Sample Quiet Tap** pours a stout with a very long name, and its sensor stopped reporting five hours ago; turn the sensor on to see its status clear. Taps 2, 3 and 5 have been on for two or three weeks, so they show how long the keg lasts; the others say "New!". Tap 5's keg is low, and Tap 2's has leaked slowly for the last nights, so it needs attention until a night without a loss. Taps 2 and 3 have guest ratings, some of Tap 3's from when it was a mystery. The cider has an IBU, which its Beverage page shows and guests don't see. Four more beers are being brewed, so every group of the bottom line has one: a Vienna lager is conditioning, a blonde ale is cold crashing, and a mystery and a pear cider are fermenting. A fifth, Sample Test Batch, is hidden from guests. There is also an IPA without a keg, an empty Sample Spare Keg to fill it into, and a kicked Sample Kicked Keg of the cider. A hidden, never-used Sample Spare Tap and a Simulation spare sensor that no Tap uses show the actions those records allow (delete, retire, disable; enabled, the Tap is an empty one on the dashboard) beside the sample Taps and sensors whose history blocks them. The recipes of all but the cider and the stout come from seven minimized, anonymized historical snapshots, which supply flavor guidance; simulated keg volume is independent of the historical batch volume. No account or external connection is created.

Wait for a sensor to say **Ready**, then pour 4, 12, 16, or a custom 1–64 fl oz (or 120, 350, 500, or a custom 30–1,892 mL when Units is metric). Beer flows at 2 fl oz a second, so a 64 fl oz growler takes 32 seconds. Readings flow on the server while you browse elsewhere, and the normal detector records the pours, which appear under **Keg Room → Filled Keg → Pour history**. Turning a sensor's **Online** switch off stops its readings and turning it on resumes them; health thresholds decide when a paused sensor becomes stale. **Noise** adds small scale fluctuations. Every sample sensor also reports serving pressure (11–13 psi). **Sample Tap 2** has a backup sensor as its second choice: switch its own sensor off, and the backup takes over within five minutes (about a minute once the simulator has run for ten); switched on again, its own sensor returns after five more. The Tap's **Sensors** tab says which one is used and why. **Sample Tap 3** has a scale and a flow meter, so its pours come from the meter and its remaining volume from the scale. **Sample Tap 4** has only a flow meter, so its remaining volume is the keg capacity minus recorded pours. It counts pulses, and its mapping gives each pulse its volume. It is a JSON address read every 10 seconds, so its page under **Connections** shows that mapping, and its pours appear about 25 seconds after they end. **Sample Tap 5** has a slow scale that reports every 10 seconds: it needs about 40 seconds to become ready, and its pours appear within about 30 seconds of ending. It is a JSON webhook, so its page under **Connections** shows a mapping you can open and preview. Switch it off during a pour and it keeps measuring; switched on again, it sends up to ten minutes of stored readings late, and the pour is still found. **Equipment** has a CO₂ tank on its own scale: it warns when it is nearly empty, after about 45 minutes, and a full one replaces it. A simulated meter's counter starts at zero whenever the simulator starts, which Tapboard reads as a meter reset.

Turning the switch off saves the sample data and returns to normal operation; enabling it again resumes the same samples and history. **Reset simulation** asks for confirmation and replaces only the sample workspace. Normal data, integration configuration, and the PIN are untouched, and browser display preferences are kept separately for each mode. Switching keeps the initiating browser signed in and signs out other Admin sessions.

The sample database sits beside the normal one with `.simulation.sqlite3` appended to its filename, in the same data volume, and uses the same migrations. No extra container, port, environment variable, or service is needed. In Simulation, Connections shows the sample scales but nothing can be added or changed there, and nothing is delivered. The Simulation page's **Live state** section shows the messages a connection would get about the sample Taps and the CO₂ tank, the MQTT topic of each, and the answer a read key would get. A read key always gets your real taproom. Devices keep updating the normal installation. The selected mode and sample data survive restarts; a pour running at shutdown stops at its last submitted volume. If the saved Simulation cannot open, Tapboard returns to the normal workspace and logs an error.

To try weighing or checking a scale, open that page first (**Keg → Weigh this empty keg**, or a Tap's **Sensors → Check the scale**), and then change what stands on the scale under **On the scale** on the Simulation page. Put its keg back before pressing **Done**. If you take the keg off without starting a check, Tapboard sees the level drop, as it would with a real scale.

## Phone tags

Each Tap's **Identity** tab and each keg's page show an address under **Phone tag**. Write it on an NFC tag with any tag app on your phone, as a web address. The tag holds only a number, so it stays right when names, beers and scales change; a new number needs a new tag. The address starts with `TAPBOARD_EXTERNAL_ORIGIN`, so set that first.

- **A Tap's tag** shows guests the beer's Story. Signed in, it offers to swap the keg, log a cleaning of this line or all lines, and check the scale. If you see the Story instead, its **Admin** link signs you in and brings you back.
- **A keg's tag** asks everyone else to sign in. Signed in, it offers what makes sense for that keg: clean, weigh, fill, or put it on a Tap. For a number Tapboard doesn't know, it offers to add the keg.

**Swap the keg** kicks the keg on the Tap, logs the line as cleaned if you tick it, and puts the next one on. It does all of that or nothing. A kick can't be undone.

Tags need your phone to reach Tapboard at that address, so with Tapboard on a remote server they don't work while your internet is down.

## Weigh kegs and check scales

**Weigh this empty keg** on a keg's page uses a scale that sends its whole weight and stands under a Tap without a keg, or under the keg's own Tap. It waits until the weight is steady, shows the old and the new weight, and asks once more when they differ by more than a pound. New kegs can start from a typical 5 gal ball lock or pin lock weight, which is marked until you weigh the keg.

**Check the scale** on a Tap's Sensors tab goes through empty, then something whose weight you know, 10 lb or more if you can. A device with a mapping (JSON webhook, JSON address, Home Assistant or MQTT) is corrected in Tapboard. For any other device it shows the numbers to enter there. With a keg on the Tap, its level is paused from the start until you press **Done**, and the Tap shows **Needs attention**. Beer poured meanwhile isn't counted, unless the Tap has a flow meter.

## System administration

**Admin → Hardware & Settings** opens into **Connections**, **Equipment**, **System** and **Activity log**.

**System** shows application readiness and version, local storage and delivery counts, default values, units and time zone, and sign-in (how long a sign-in lasts, and the PIN). **Units** applies to the displays and to every Admin page and form: US shows gal, fl oz, lb, psi, ft, in and °F, and metric shows L, mL, kg, kPa, m, mm and °C. Units and time zone also holds the household's time zone (UTC until changed), which Admin dates, pour-history days ("yesterday") and the default date of a new Filled Keg use; public displays never show it. **Activity log** has three tabs: the log itself, which you can filter by category, the active **Admin sessions**, and **Retention** settings. Activity pages hold up to 50 entries. Stored records never call an external service or show credentials, private notes, raw payloads, or configured endpoints.

Default values set the final gravity for a beverage that has none, and the serving size for the servings left; a Beverage's own density and pour-size overrides take precedence. Changes apply to future telemetry and keep completed pours.

**Sign out when idle for** and **Sign out in any case after** can be set from one minute to one year; the first can't be longer than the second. A saved policy overrides the environment defaults. Shorter limits apply to existing sessions immediately; longer limits cannot revive an expired session or extend its original absolute deadline. **Activity log → Admin sessions** lists up to 100 active sessions, marks the current one, and can sign any of them out.

Retention runs one bounded pass per minute. Reading history (hourly and daily min, max, mean, and last value per Tap and metric) keeps hourly rows for 30 days and daily rows for 730 days by default; both are **Activity log → Retention** settings, and Admins can read it from `GET /api/admin/taps/:tapId/telemetry/rollups`. Raw telemetry, receipts, Activity, finished deliveries, and expired sessions are pruned by their own settings, while domain history, epochs, completed pours, calibration, maintenance, and deletion audits are kept. In Simulation, data settings, Activity, and storage diagnostics belong to the sample workspace; sessions, the PIN, and session policy are shared.

## Diagnose failures

Guests see only whether the display itself works: the public header says **Offline** while a page has lost its connection to Tapboard, and clears it when the connection returns. A card says how old its last reading is once the reading reaches the Tap's **scale availability** "degraded after" limit (five minutes by default).

**Admin → Home** lists the Taps and Equipment that need attention, each with its reason and a link to its details. It also shows connectivity, which summarizes enabled Tap input checks, every enabled Brewfather account, and outbound destinations marked **Required** (off by default):

| Indicator                      | Meaning                                                                                                                                                |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Green **Connected**            | Every required check has confirmed healthy evidence.                                                                                                   |
| Yellow **Partly connected**    | A check is pending, an input is stale, or something fails while other connections work.                                                                |
| Red **Disconnected**           | No connection works, and a required one has missing or unavailable credentials, an authentication failure, a sustained outage, or critical input loss. |
| Grey **Nothing connected yet** | There is no connection.                                                                                                                                |

A required outbound failure counts as transient at first and as lost after five minutes of continuous failure; authentication and configuration failures count as lost at once. The indicator is red only when no other connection works. Optional and deliberately disabled integrations do not affect the indicator, but a required integration disabled because its credentials are missing keeps counting as lost. Brewfather reports Connected only after a successful request with its current settings; saving credentials does not validate them. A linked beverage that failed or whose batch is missing counts as a transient failure; one that is only waiting for its turn does not. Changing an outbound endpoint or credentials also needs a fresh success. **Admin → Connections** shows the status of each connection, and the indicator is re-checked every 15 seconds.

Tapboard sends Brewfather at most 100 requests an hour (Brewfather allows 500). Each hourly sync, and **Refresh Brewfather now**, refreshes beers in kegs, then batches that are fermenting or conditioning, then new, changed, or failed ones, then 20 of the others in turn. With 150 linked beverages, each is refreshed about every 8 hours. When the limit is reached, the rest wait for a later sync, which is not an error. **Admin → Connections → Brewfather** shows how many linked beverages are refreshed, waiting, and failed.

**Admin → Connections** lists every scale, JSON webhook, JSON address, Brewfather, Home Assistant, MQTT, webhook, read key and maintenance key connection with one of four words:

| Status                     | Scale or sensor                                                                                                        | Brewfather                                                               | Home Assistant, webhook, Discord                                            |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| **Working**                | Readings arrive.                                                                                                       | The last check worked.                                                   | The last delivery or test worked.                                           |
| **Waiting for first data** | No Tap in service uses it, or no reading arrived.                                                                      | Not checked since its account or key was saved.                          | Nothing sent or tested since it was set up or changed.                      |
| **Needs attention**        | A reading was refused in the last hour and none was accepted since, or a Tap that uses it has had no reading too long. | The key is missing or unreadable, a beer failed, or it can't be reached. | The last delivery or test failed, or a token, address or secret is missing. |
| **Off**                    | Removed.                                                                                                               | Turned off.                                                              | Turned off or removed, or stopped until you turn it on again.               |

Each connection's page has a **History** of its last 200 results in plain sentences, with no payloads or secrets, and **Test connection** where Tapboard can make the call. A webhook test sends an envelope whose `event_type` is `connection.test`, so a receiver that acts on every event should ignore that type. A test sends the saved key or token only to the address it was saved for, and doesn't turn a connection on. Tapboard can't call a scale or a JSON webhook's device, so its next reading is the test.

A **JSON webhook** has the same status words as a scale. It also waits while a message arrived but nothing is mapped yet, and needs attention when its messages can't be read, none of the mapped fields arrive, or a mapped value isn't a number three times in a row or is too high or low.

A **Home Assistant** connection can also give readings, and its one status covers both directions: any problem means Needs attention, and arriving readings count as Working even if no event was ever sent. If it needs attention because of a sensor:

- "Home Assistant has no number for Tap 2's temperature": the sensor said `unavailable`, `unknown` or some other text three times in a row. Check the device in Home Assistant.
- "Home Assistant has none of the chosen sensors": they were renamed or removed there, or the token's user may not see them. Choose them again under **Edit mapping**.

Turning the connection off stops both directions.

An **MQTT broker** connection works the same way: one status for what it reads and what it gets. One that only reads waits until the first reading arrives. If it needs attention:

- "The broker refused the user name or password": Tapboard doesn't try again until you save another one or press **Test connection**.
- "That address is on a private network or this server": turn on **Allow private network address**. Tapboard's own server is always refused, so for a broker on the same machine use its address on your network.
- "The broker's certificate can't be trusted": the certificate must be valid for the name in the address. For a certificate of your own authority, mount its file into the container and set `NODE_EXTRA_CA_CERTS` to its path.
- "The broker doesn't let Tapboard read one of the topics": check the broker's access rules for the user.
- Live state works in Tapboard but doesn't arrive: a broker doesn't say so when a user may not write to a topic. Allow the user to write to `tapboard/#`, and to `homeassistant/device/#` for Home Assistant's devices. The first word is the **Topic word** under **Live state**.

A **read key** waits until it was used once, and then works. It has no Test, because your program does the asking. Nobody can change anything with it; **Replace key** stops the old one at once.

A **maintenance key** also waits until it was used once. It can only log that a line or a keg was cleaned; [Telemetry clients](telemetry-clients.md#9-log-a-cleaning-from-home-assistant) shows how to use one from Home Assistant.

A **JSON address** works the same way, but Tapboard does the asking. It needs attention after three failed reads in a row, and is then read once a minute until one works. If it can't be reached:

- "That address is on a private network or this server": turn on **Allow private network address** for a device on your home network or VPN. Tapboard's own server is always refused.
- "Can't find that address": names ending in `.local` often don't work inside Docker. Use the device's IP address, and give the device a fixed one in your router.
- "Can't reach that address": the Tapboard server must be able to reach the device. A server outside your home, such as a VPS, needs a VPN to it; a JSON webhook, which the device sends itself, doesn't.

A new key is shown once, right after you add the connection or choose **Replace key**. Copy it before you leave the page: a reload or a lock removes it, and Tapboard can't show it again. If the answer got lost on the way, Tapboard says so and makes no second key; choose **Replace key** to get a new one. Changing the PIN signs out every browser, and wrong current PINs count toward the same limit as wrong sign-ins.

**Filter**, **Message format** and **Live state** each have a page, linked from the connection's page:

- **Filter** chooses the Taps, the Equipment, the lowest severity of warnings and the **quiet hours**. Without one, a connection gets everything its event switches allow. Saving a filter doesn't take back events that already wait to be sent.
- **Quiet hours** use the household's time zone. In them, pours aren't sent at all and everything else waits until they end; the connection's page says how many messages wait. **Send real problems anyway** lets a fast leak, a silent scale, and temperature, pressure and Equipment warnings through. MQTT brokers get no events, so they have no quiet hours.
- **Message format** (webhooks) is Tapboard's standard JSON, the same with names, a Discord message, or JSON you write, with a preview from made-up data. **Start from** has ready-made templates for ntfy, Gotify and Brewfather. For **ntfy**, use the server's own address (such as `https://ntfy.sh/`) and write your topic in the template. For **Gotify**, use the address that ends in `/message` and save the app's token as the secret header `X-Gotify-Key`. Brewfather's Custom Stream accepts one message per 15 minutes for each device, so set both times under **Live state** to 15 minutes.
- **HTTP method and address** (webhooks) are configurable. Choose POST, PUT or PATCH. POST is the default. The encrypted address may include `{{tap.number}}` or `{{equipment.id}}` in its path. For example, `https://receiver.example/taps/{{tap.number}}/current-keg` can receive each Tap's live state without a separate connection per Tap. A message needs the corresponding identifier to send. **Test connection** makes a real request with sample identifiers, including Tap 99. Use a disposable receiver when a test would write to the destination.
- **Live state** sends what is on each Tap and how much is left: when a level moved by 1% of the keg or a temperature by 0.5 °C (at most once a minute per Tap), within seconds after a new keg or a Mystery change, and again every 15 minutes. You can change these numbers. For Home Assistant, the page shows sensors to paste into `configuration.yaml`, and an automation that sends each message to your phone. For an MQTT broker, it lists each topic, and **Add them to Home Assistant** makes a device for each Tap in a Home Assistant that uses the same broker. The broker stores the last message of each topic; Tapboard deletes the ones it no longer sends. If the broker is away or the connection is off when you remove the connection or change its topic word or address, the old ones stay until you delete them there. Give each Tapboard on one broker its own **Topic word**, and not one that a topic you read starts with. Only the newest state counts, so after a break a receiver gets each state once.

A Mystery Tap stays hidden in every format unless you turn on **Show Mystery Taps' real names** for that connection.

If the history says "Live state not sent", events may still work: the two are sent separately. A receiver that answers with an error for one message keeps getting the others.

Events Tapboard stopped trying to send are under **Not delivered** on the connection's page. A slow or failing destination never holds up the others, and an event that keeps failing is retried for up to 24 hours. When a destination's queue is full, new events for it are dropped and the Activity log says "Delivery queue is full, so new events are not queued" once; "Delivery queue has room again" follows when the queue is at most 80% full. "A stored event could not be read" usually follows going back to an older image; upgrade again, then choose Retry. If a proxy in front of Home Assistant needs a login, save it as a secret header on the destination. Tapboard turns off a connection whose token or secret header value is missing; enter it again and turn it on.

Admin forms, autosaves, and pages explain known failures. An operational error shows a reference that matches one structured JSON event in the container log, with the operation, error code, severity, and, when available, the provider's HTTP status and retry delay. Logs never contain credentials, submitted forms, cookies, request headers, raw exception text, or provider response bodies, so a reference is enough for a support report; avoid copying secret-bearing input or interpolated Compose configuration into one. Brewfather's manual refresh distinguishes failed, partial, skipped, and verified work, and background failures are logged when their classification changes, then suppressed until a verified recovery. Logging never changes whether a change succeeds.

A startup warning identifies missing or invalid key configuration, or stored credentials that the current key cannot decrypt. Restore the original key or use rotation, and keep the data volume.

The public display keeps rendering when part of a Tap card or Story fails, falling back to "waiting for measurement", no temperature, no forecast, unknown health, hidden metrics, or the cached recipe. Each fallback logs a `warn` event, `Public story projection degraded`, with the operation, the Tap or Beverage id, and the error code and category, at most once per 15 minutes per operation and subject. The operations are `story.detector_diagnostics`, `story.serving_temperature`, `story.forecast_summary`, `story.health`, `story.display_settings`, `story.pour_history`, and `story.recipe_snapshots`. A Tap showing "waiting for measurement" alongside these events points to a bug or an unavailable dependency rather than missing telemetry. The Admin Filled Keg page also keeps rendering when pour history fails: it shows "Pour history is unavailable right now" and logs operation `admin.fill.pour_history`.

Follow the production logs with the same environment file and project:

```sh
docker compose logs -f --tail=200 tapboard
```

## Tasting history and upgrades

[Take a backup](#back-up-and-restore) before the first start on schema 12. Schema 12 lets one guest link lead to several beverages. Links, recovery links, answers and results from before it stay as they are. Schema 11 adds a place on the display for each Tap, empty until you move one, so nothing moves on upgrade. Schema 10 adds short-lived Admin action replies to prevent duplicate writes on retry. Schema 9 adds line and unbound signal targets while preserving existing mappings and credentials. The Activities migration preserves legacy parties, answers, decisions and signed browser receipts. Schema 8 adds independent judging publication snapshots, carries forward existing explicit Story publications and closes any previously active discussion rounds. Keep the verified backup from the previous version. To roll back, stop the service, preserve the newer database, then restore the earlier backup with its matching release. Changes made since that backup will be absent.

Start a tasting from **Events → Tastings**, a beverage’s **Flavor** tab or a Tap’s tag at any time. Tasting alone opens straight on the bars. Three switches on top turn on the BJCP style range, recipe hints and **Public result**, and the next tasting opens with them as you left them. Only the bars you tap are saved. Once recipe hints were shown, a tasting no longer counts as tasted blind, also if you switch them off again. The latest public tasting supplies flavor results to the guest Story when the drink is on tap and Flavor is visible.

Use **Flavor** to change the latest tasting or permanently delete a tasting. The history belongs to the beverage. Removing a Filled Keg clears its reference. If removal also deletes the beverage, all its tastings go with it. Backups include private notes and any individual party responses present when the backup was created. Protect them accordingly.

Tapboard matches the beverage’s saved style name automatically. To choose a private reference style, use **Info** for a custom beverage or **Presentation** for a linked Brewfather batch.

Open **Beverages → Calibration** to compare submitted answers from all tasting modes with today's recipe estimate and the estimate stored at tasting. Choosing the step that a recipe hint shows counts as an exact match against that stored value. Calibration shows a blind breakdown and recipe-showing response counts. Each comparison shows a percentage from ten beers per bar. The report follows the active workspace.

## Tasting parties

Open **Admin → Events**. **Tastings** holds tastings, alone or with a group. **BJCP Judging** holds solo scoresheets and judging sessions with guests. Each has tabs for current work and for **History**. **Tap Wars** and **Mystery Taps** are there too. A beverage’s **Flavor** tab leads to a tasting of that beverage.

To taste with a group, choose **Start tasting** and go through four steps: group or solo, up to 12 beverages, the setup, and what guests see. **Open tasting** shows names, style and strength. **Blind tasting** shows “Beer 1” and so on until the result. A Mystery beverage stays hidden either way. Share the guest link or open the **big screen** with its QR code: one beverage at a time, with the group’s average moving as answers come in while **Live results** is on. Guests see the group on their phones once they have answered a beverage. Every choice except how long guests can open their results can be changed until the tasting ends. The same link leads to every beverage, and **New participant** passes a phone on.

Tasting uses Tapboard's sensory bars, flavor words and optional recipe hints. For BJCP judging, open **BJCP Judging**, choose the beverage and start a solo scoresheet or a judging session. Select the judging format, confirm the style and fill in declarations. Use **Unknown** for required details you cannot verify. If more than one Tap pours the beverage, choose the Tap for a solo scoresheet, so its keg and age are recorded. Saving a change to a solo scoresheet records a new revision on the original snapshot. Solo scores are private. An unfinished solo or host scoresheet stays on the device for 30 days after its last change, also after a reload or a lock. Saving or discarding it removes it.

For a tasting or a judging session, choose a Filled Keg or a beverage that is off tap. Each can be in one open tasting and one open session. Guests of a tasting submit their bars and words, and guests of a session submit a judge sheet. A party started before December 2026 can have both. It appears under Tastings and under BJCP Judging. A successful first submission takes one of the 100 places that each beverage or session has. Opening the link and saving a local draft do not allocate a place. Voting closes after 24 hours. Taking a keg off tap closes it for that beverage only. In a party from before schema 7, a Mystery change that conflicts with what is shared closes it too.

Blind judging defaults to on. Guests see the entry number and permitted declarations while scoring. In a party with both sections, casual and BJCP can close and publish independently. Published snapshots appear under the entry number while the other section is still accepting submissions. A published result can reveal the beverage identity once both sections stop accepting submissions. Mystery can still hide the declared style, reference link, identity or results. Submitted blind sheets lock unless the host reopens one before scoring closes. Non-blind sheets remain editable until scoring closes, with an immutable revision for every committed save.

Choose **I am not judging this session** during setup to release the host score guard. Otherwise, the guard lasts until the host submits or closes scoring. **Show scores anyway** releases it early and records private provenance. The host can still submit and counts once as a non-blind judge.

### Review, moderation and publication

For a tasting, choose **End tasting**, check the result and choose **Save result**. It saves one tasting for each beverage. **Leave out** keeps a beverage from being saved, and a tie shows which other steps you can choose. Without a decision, the single answers are deleted after 30 days. For a judging session, choose **Close scoring**, then **Approve scoresheet** on each sheet that counts. Approval stages a sheet for the next **Publish results**, which freezes a numbered snapshot. Use **Republish results** to add late approvals. One or two approved sheets can publish a personal-only result. Three approved sheets are required for guest group statistics. A static warning appears after reveal if a published spread exceeds seven points.

Use **Exclude scoresheet** with a private reason. Before the first BJCP publication, **Restore scoresheet** returns a sheet to Pending review in one step. After publication, both actions show a preview before saving. Revoking guest access leaves accepted scores in the aggregate. The host can use **Set an agreed consensus** when at least two sheets are approved. Keep it separate from the original individual scores.

Use **Publish score to Story** to publish separately after both sections close. This requires a published BJCP snapshot with at least three approved sheets and applicable Mystery visibility. A Story shows only the score, classification and judge count. Explicitly publishing a new Story score can replace the prior one. Moderation removes a Story score that falls below the three-judge minimum. An eligible restoration can return that score automatically, as shown in the preview.

### Guest access, shared devices and printing

Save the private recovery link after submitting. It works across devices until expiry or revocation, moving access to the receiving browser. Use the selectable URL field if clipboard copying fails. A recovery link carries its secret in the URL fragment, which stays out of ordinary request URLs. Tapboard stores a digest and exchanges the secret through a protected POST. HTTP sends secrets over the local network without encryption.

On a shared device, save the recovery link and then confirm **Switch participant**. This leaves the old sheet in place and clears the active browser session, drafts and remembered profile. **Clear saved judge profile** removes the remembered profile separately. Profile memory is opt-in and can include contact details.

The default under **System → Tasting party guest access** is filled in for each new tasting and session. Each party can retain access until revoked or expire it a set number of days after voting closes. Revoking or expiring access hides individual answers and sheets. Casual answers that still contribute to an undecided result are retained internally until aggregation is safely persisted. Private host history survives guest access expiry. The legacy 30-day signed-receipt flow still applies to parties created before schema 7.

Use **History** under Tastings or BJCP Judging to filter by beverage, date and decision. BJCP Judging also separates solo scoresheets from sessions. The snapshot records the entry and known keg, tap and age at evaluation time. Deleting a Filled Keg preserves evaluations for the surviving beverage. Deleting the beverage also deletes its sheets, revisions, parties and publications. Use **Print my evaluation** or **Print all accepted sheets** and choose Print or Save as PDF in the browser. Contact details are off by default. Backups contain private evaluations and any retained guest answers, so protect them as you would the live database.

Tapboard independently implements traditional BJCP scoring. It uses the Beer 2021, Mead 2026 and Cider 2025 v2 taxonomy and declaration requirements. See the [BJCP guidelines](https://www.bjcp.org/bjcp-style-guidelines/), [2026 Mead announcement](https://www.bjcp.org/news/2026-mead-guidelines-official-announcement/) and [name and logo policy](https://www.bjcp.org/policies/logo-and-name-usage-policy/).

A new or reset Simulation workspace includes a tasting of four beverages that is open, one that waits for you to check it, a finished one, and a blind judging session with three sample sheets ready to review and publish.
