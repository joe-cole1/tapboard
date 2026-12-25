# Tapboard

Tapboard is a self-hosted taproom display for one homebrewing household. It shows what is on tap, detects pours from keg-scale and flow-meter telemetry, forecasts when each keg runs out, syncs recipes from Brewfather or imports them from recipe files, gives recipe-based flavor guidance, and raises health incidents that can be sent to Home Assistant or any webhook. It can read sensors from an MQTT broker and send its state there. It runs as one Node 24 process with SQLite and server-rendered pages: `/` is the public dashboard and `/admin` is the PIN-protected Admin. Pages work without JavaScript, and Home Assistant, Brewfather, an MQTT broker, and every destination are optional.

## Quick start

Install Node 24 and the locked dependencies (`better-sqlite3` may need a C/C++ toolchain to build):

```sh
npm ci
```

Set the four-digit Admin PIN over stdin, then start the server. `TAPBOARD_EXTERNAL_ORIGIN` must be the address you open in the browser, or Admin sign-in fails:

```bash
export TAPBOARD_EXTERNAL_ORIGIN=http://127.0.0.1:3000
IFS= read -r -s TAPBOARD_NEW_PIN; printf '\n'
printf '%s\n' "$TAPBOARD_NEW_PIN" | npm run operator:reset-pin
unset TAPBOARD_NEW_PIN
npm start
```

Open http://127.0.0.1:3000. A ready server answers `GET /healthz` with HTTP 200 and `{"status":"ok","schemaVersion":1}`; readiness covers only the local application and database, not integrations.

To try Tapboard without hardware, sign in, open **Admin → Simulation**, and turn on **Enable simulation** (see [Simulation](docs/operations.md#built-in-simulation)). The dashboard's **Settings** link always leads to Admin, even with no taps or with integrations offline.

For a server, use the ready-made image; you need only Docker. [Operations](docs/operations.md#deploy-with-compose) shows how to install, update and go back.

## Configuration

Tapboard reads environment variables only:

| Variable                         | Default                                                 | Purpose                                                                                                                                  |
| -------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `TAPBOARD_HOST`                  | `127.0.0.1`                                             | Listen address                                                                                                                           |
| `TAPBOARD_PORT`                  | `3000`                                                  | Listen port                                                                                                                              |
| `TAPBOARD_DATABASE_PATH`         | `data/tapboard-v2.sqlite3` (from the working directory) | SQLite file; its directory is created when needed                                                                                        |
| `TAPBOARD_EXTERNAL_ORIGIN`       | unset                                                   | The exact `http`/`https` origin browsers use. Admin sign-in and changes are accepted only from this origin.                              |
| `TAPBOARD_TRUSTED_PROXIES`       | unset                                                   | Comma-separated exact addresses of reverse proxies whose `X-Forwarded-For` names the visitor, so wrong PINs are counted for each visitor |
| `TAPBOARD_SECRET_KEY`            | unset                                                   | Canonical 32-byte base64url key that encrypts integration credentials                                                                    |
| `TAPBOARD_SESSION_INACTIVITY_MS` | `2592000000` (30 days)                                  | Admin session inactivity limit, until a policy is saved in System                                                                        |
| `TAPBOARD_SESSION_ABSOLUTE_MS`   | `31536000000` (365 days)                                | Admin session absolute limit, until a policy is saved in System                                                                          |
| `TAPBOARD_SHUTDOWN_GRACE_MS`     | `5000`                                                  | How long shutdown waits for open requests                                                                                                |

`.env.example` is a template for the Compose `.env` file. The production Compose file adds its own deployment variables and accepts a few legacy names; [operations](docs/operations.md) lists them.

The Admin PIN is exactly four ASCII digits; there is no default PIN and no browser reset. `TAPBOARD_SECRET_KEY` is independent of the PIN. Without it, or with the wrong key, stored integration credentials are unavailable but Tapboard keeps working and keeps the encrypted rows. Never put the PIN or key in a command argument, log, or browser field.

## Operator commands

Each command reads secrets only from stdin and prints only safe metadata. In a container, run it with `docker compose … exec -T tapboard`; restoring needs Tapboard stopped.

| Command                                                         | Purpose                                                                                                                                                    |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node src/operator/reset-pin.ts`                                | Set or reset the Admin PIN from one stdin line; revokes every session                                                                                      |
| `node src/operator/rotate-secret-key.ts`                        | Re-encrypt every stored credential, reading the old key and then the new key from stdin                                                                    |
| `node src/operator/backup.ts [--keep count] [target-directory]` | Write integrity-checked online copies of the database (and the saved Simulation) to `<database directory>/backups` by default; `--keep` deletes older ones |
| `node src/operator/restore.ts [--simulation]`                   | Replace the database with a backup from stdin, after checking it                                                                                           |

In a checkout, `npm run operator:reset-pin` and the others do the same.

[Operations](docs/operations.md) covers each in detail, including copying backups off the host and restoring.

## Development checks

| Command             | Purpose                                                                                                                                                                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`     | The full gate CI runs: format, lint, types, architecture and CSS rules, and the unit tests                                                                                                                                                  |
| `npm run check:css` | The stylesheet rules only: no inline CSS, no undefined or unused classes, no duplicate selectors, every rule in a cascade layer, no colour literals outside the palettes, no `!important`, buttons only through `.button` and its modifiers |
| `npm run test:e2e`  | The Playwright browser suite against a throwaway fixture server                                                                                                                                                                             |

[Development](docs/development.md) lists every command.

## Features

- **Telemetry devices.** Scales, temperature and pressure probes, flow meters, and bridges post readings to `/api/v1/telemetry` with a per-source key. Each Tap has optional level (scale), condition (temperature, pressure), and flow (flow meter) sources; with a flow source, pours come from the meter and a scale gives remaining volume. [Telemetry clients](docs/telemetry-clients.md) has `curl` and ESP32 examples and covers Home Assistant sensors; the contract is [`openapi/telemetry-v1.json`](openapi/telemetry-v1.json).
- **JSON webhooks.** A device that posts its own JSON needs no script: point it at its connection's address and choose in Admin what each field means, with a live preview. Weight, volume, percentage, temperature, pressure, pulses and flow rate are understood, and mappings can be exported and imported.
- **JSON addresses.** A device that can't post but answers with JSON at an address on your network works too: Tapboard reads that address every 5 seconds to 2 minutes and uses the same mapping.
- **Home Assistant sensors.** A scale, probe or flow meter that is already in Home Assistant can feed a Tap: pick its sensors by name in Admin, with no automation or YAML.
- **MQTT sensors.** A device that only speaks MQTT can feed a Tap through a broker you already run: Tapboard finds the topics and you choose what each one says, a plain number or a field of its JSON.
- **A second choice for every sensor.** Each of a Tap's jobs can have up to three sensors in order. When one goes quiet, the next takes over by itself, and the first returns after five steady minutes, without a false or double pour.
- **Equipment.** A sensor that belongs to no Tap, such as a CO₂ tank's scale or a keezer thermometer, gets a name, its latest readings, and a low or high limit that warns in Admin and at your destinations.
- **Recipe flavor guidance.** Brew Story shows eight axes (malt, hops, bitterness, sweetness, body, roast, tartness, alcohol). Each comes from a manual override, the recipe, a reviewed style baseline, or shows as unknown. It is a deterministic heuristic over a local catalog of producers' ingredient data, not a trained model, and needs no extra service. A linked Brewfather batch's description is its recipe `teaser`; batch and recipe notes are never shown. See [the flavor model](docs/flavor-model.md) and [catalog sources](docs/flavor-catalog-sources.md).
- **Brewing.** The line under the Tap cards can show more than On Deck: batches that are conditioning, cold crashing or fermenting, with the days left or the days so far. Brewfather supplies the stage and the planned days, and a beverage without Brewfather takes a stage and a date by hand. Any batch can be hidden or kept a mystery. See [operations](docs/operations.md#show-what-is-brewing).
- **Recipe file import.** **Add from a file** turns each recipe in a file into a beverage. A Custom beverage can also take one recipe file: a Brewfather batch or recipe JSON export, BeerJSON, or BeerXML (BeerSmith, Brewer's Friend, Grainfather and others export it). It feeds the recipe sheet and flavor guidance with no Brewfather account; see [operations](docs/operations.md#import-a-recipe-file).
- **Mystery Tap and Tap Wars.** A keg can hide its beer's identity from the moment it is assigned, or earlier, and reveal chosen fields, and two Taps can compete in an anonymous public vote.
- **How long a keg lasts.** A card says "About 10 days" once a keg has been on for a week, from how much was poured lately, and "New!" before that. During a real pour it shows the beer running.
- **Guest ratings.** Guests can press "Not for me", "Good" or "Love it" on a beer's Story, also for a mystery beer. Story shows how many likes the keg has. The full counts, also of "Not for me", are only in Admin, per keg and per beverage.
- **Connections.** One list shows every scale, JSON webhook, JSON address, Brewfather, Home Assistant, MQTT, webhook, read key and maintenance key connection, whether it works, and a readable history of its last 200 results. A Test button checks a connection without waiting for a pour.
- **Outbound events.** Pours, keg changes, low kegs, kegs that will soon be empty, health transitions, and integration status changes can go to Home Assistant (`tapboard_event`) or webhooks (public addresses, or LAN and VPN receivers such as n8n over Tailscale when **Allow private network address** is on), each marked Required or optional for Admin's connectivity status.
- **Live state.** Home Assistant, a webhook or an MQTT broker can also get what is on each Tap and how much is left, when it changes and on a schedule, for example to show your Taps on a Home Assistant dashboard or in Brewfather's Custom Stream. Over MQTT, Home Assistant can add the Taps as devices by itself.
- **Read API.** Your own program or device can ask `GET /api/v1/state` for the same state, with a key that can only read and only what you choose. The contract is [`openapi/state-v1.json`](openapi/state-v1.json).
- **Weighing and checking scales.** Any scale that already reports to Tapboard can weigh an empty keg, on a free Tap or on the keg's own. A guided check with a known weight finds what a scale gets wrong and corrects it, also while a keg is on the Tap.
- **Phone tags.** Put an NFC tag on a Tap or a keg. Your phone then opens a page with what makes sense now: swap the keg in one step, log a cleaning, weigh a keg, or fill it. Guests who scan a Tap see its Story. See [operations](docs/operations.md#phone-tags).
- **Maintenance API.** A button or Home Assistant can log that a line or a keg was cleaned at `POST /api/v1/maintenance`, with a key that can do nothing else. The contract is [`openapi/maintenance-v1.json`](openapi/maintenance-v1.json).
- **Filters and message formats.** Each connection chooses which Taps, Equipment, events and warnings it gets. A webhook gets Tapboard's standard JSON, the same with names, a Discord message, or JSON you write yourself, with ready-made templates for ntfy, Gotify and Brewfather.
- **Messages for your phone.** Each event is one plain sentence with an icon, such as "Tap 2 (Galaxy Pale) is low: 19% left.", and a keg is announced as low, almost empty or empty soon only once. Each connection can have quiet hours, in which only real problems arrive.
- **Slow leaks.** A warning when a keg loses a small glass of beer two nights in a row and nobody poured.
- **System administration.** **Admin → System** has readiness, storage and delivery counts, default values, units, and sign-in; **Admin → Logs** has the Activity log, Admin sessions, and retention; see [operations](docs/operations.md#system-administration).
- **Built-in Simulation.** A saved sample taproom with simulated scales and flow meters, kept apart from real data; see [operations](docs/operations.md#built-in-simulation).

Admin error messages carry a reference that matches one sanitized event in the server log; [operations](docs/operations.md#diagnose-failures) explains the connectivity indicator and diagnostics.

## Documentation

- [Operations](docs/operations.md): production Compose, reverse proxy, PIN and key, backup and restore, Simulation, System and Logs, diagnostics.
- [Development](docs/development.md): running from source, tests, the development container, and pull requests.
- [Architecture](docs/architecture.md): the current design.
- [Telemetry clients](docs/telemetry-clients.md) and the contracts [`openapi/telemetry-v1.json`](openapi/telemetry-v1.json) and [`openapi/json-webhook-v1.json`](openapi/json-webhook-v1.json): sending readings; and [`openapi/state-v1.json`](openapi/state-v1.json): reading the current state; and [`openapi/maintenance-v1.json`](openapi/maintenance-v1.json): logging a cleaning.
- [Flavor model](docs/flavor-model.md) and [flavor catalog sources](docs/flavor-catalog-sources.md).
- [`docs/adr/`](docs/adr/) and [`docs/history/rebuild/`](docs/history/rebuild/): the decisions and records behind the v2 rebuild. They are background, not requirements.

The code and its executable configuration are the source of truth. When a document disagrees with the code, trust the code and fix the document.

## License

[MIT](LICENSE). The fonts in `public/fonts/` have their own licenses, which are next to them.
